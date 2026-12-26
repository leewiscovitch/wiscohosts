import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { SftpClient, SftpError, type SftpTransport } from "./client.ts";
import { FX, FXF, FXP, Framer, Reader, Writer, packet, type RawAttrs } from "./packets.ts";

// A small SFTP v3 server in memory, over two streams, with knobs for what a test needs to see.
interface Knobs {
  extensions?: [string, string][];
  dirBatch?: number; // names per READDIR answer
  reverseReads?: boolean; // READ answers held and sent back in reverse order
  maxRead?: number; // a READ answers at most this many bytes
  noSizeOnFstat?: boolean;
  silentOn?: number; // packet type never answered
  noVersion?: boolean;
  denied?: string[]; // paths answered PERMISSION_DENIED
  unsupported?: number[]; // types answered OP_UNSUPPORTED
  dropAfterWrites?: number; // the connection ends after this many WRITEs arrived
}

class Server {
  files = new Map<string, Buffer>();
  dirs = new Set<string>(["/"]);
  log: { type: number; path?: string; handle?: string; offset?: number; len?: number }[] = [];
  handles = new Map<string, { path: string; dir: boolean; listed?: number }>();
  maxInFlightReads = 0;
  writes = 0;
  closedHandles: string[] = [];
  private nextHandle = 0;
  private held: Buffer[] = [];
  private input = new PassThrough();
  private output = new PassThrough();
  private framer = new Framer();
  private endedResolve!: (v: { code: number | null; stderr: string }) => void;
  private gone = false;
  transport: SftpTransport;
  knobs: Knobs;

  constructor(knobs: Knobs = {}) {
    this.knobs = knobs;
    const ended = new Promise<{ code: number | null; stderr: string }>((r) => (this.endedResolve = r));
    this.transport = {
      input: this.input,
      output: this.output,
      ended,
      kill: () => this.drop(),
    };
    this.input.on("data", (c: Buffer) => {
      if (this.gone) return;
      for (const p of this.framer.push(c)) this.handle(p.type, new Reader(p.body));
    });
    this.input.on("end", () => this.drop(0));
  }

  drop(code: number | null = null): void {
    if (this.gone) return;
    this.gone = true;
    this.output.end();
    this.endedResolve({ code, stderr: "" });
  }

  private send(type: number, w: Writer): void {
    if (!this.gone) this.output.write(packet(type, w));
  }
  private status(id: number, code: number, msg = ""): void {
    this.send(FXP.STATUS, new Writer().u32(id).u32(code).string(msg).string(""));
  }
  private attrsOf(path: string): RawAttrs {
    if (this.dirs.has(path)) return { size: 0, permissions: 0o40755, atime: 1, mtime: 2 };
    return { size: this.files.get(path)!.length, permissions: 0o100644, atime: 1, mtime: 2 };
  }
  private exists(path: string): boolean {
    return this.files.has(path) || this.dirs.has(path);
  }
  private flushHeld(): void {
    for (const b of this.held.reverse()) this.output.write(b);
    this.held = [];
  }

  private handle(type: number, r: Reader): void {
    if (type === FXP.INIT) {
      if (this.knobs.noVersion) return;
      const w = new Writer().u32(3);
      for (const [k, v] of this.knobs.extensions ?? []) w.string(k).string(v);
      this.send(FXP.VERSION, w);
      return;
    }
    const id = r.u32();
    if (type === this.knobs.silentOn) return;
    if (this.knobs.unsupported?.includes(type)) return this.status(id, FX.OP_UNSUPPORTED, "unsupported");
    const pathTypes: number[] = [FXP.OPEN, FXP.LSTAT, FXP.STAT, FXP.OPENDIR, FXP.REMOVE, FXP.MKDIR, FXP.RMDIR, FXP.REALPATH, FXP.RENAME];
    let path: string | undefined;
    if (pathTypes.includes(type)) {
      path = r.string();
      this.log.push({ type, path });
      if (this.knobs.denied?.includes(path)) return this.status(id, FX.PERMISSION_DENIED, "Permission denied");
    }
    switch (type) {
      case FXP.REALPATH:
        return this.send(FXP.NAME, new Writer().u32(id).u32(1).string(path === "." ? "/home/x" : path!).string("").attrs({}));
      case FXP.STAT:
      case FXP.LSTAT:
        if (!this.exists(path!)) return this.status(id, FX.NO_SUCH_FILE, "No such file");
        return this.attrsWithId(id, path!);
      case FXP.OPEN: {
        const flags = r.u32();
        r.attrs();
        const has = this.files.has(path!);
        if (flags & FXF.EXCL && has) return this.status(id, FX.FAILURE, "Failure"); // as Windows' and Linux' OpenSSH say it
        if (!has && !(flags & FXF.CREAT)) return this.status(id, FX.NO_SUCH_FILE, "No such file");
        if (!has || flags & FXF.TRUNC) this.files.set(path!, Buffer.alloc(0));
        return this.newHandle(id, path!, false);
      }
      case FXP.OPENDIR:
        if (!this.dirs.has(path!)) return this.status(id, FX.NO_SUCH_FILE, "No such file");
        return this.newHandle(id, path!, true);
      case FXP.FSTAT: {
        const h = this.handles.get(r.string())!;
        if (this.knobs.noSizeOnFstat) return this.send(FXP.ATTRS, new Writer().u32(id).attrs({ permissions: 0o100644 }));
        return this.attrsWithId(id, h.path);
      }
      case FXP.READ: {
        const hs = r.string();
        const offset = r.u64();
        const len = r.u32();
        this.log.push({ type, handle: hs, offset, len });
        const data = this.files.get(this.handles.get(hs)!.path)!;
        let reply: Buffer;
        if (offset >= data.length) {
          reply = packet(FXP.STATUS, new Writer().u32(id).u32(FX.EOF).string("EOF").string(""));
        } else {
          const n = Math.min(len, this.knobs.maxRead ?? len, data.length - offset);
          reply = packet(FXP.DATA, new Writer().u32(id).string(data.subarray(offset, offset + n)));
        }
        if (!this.knobs.reverseReads) return void this.output.write(reply);
        this.held.push(reply);
        this.maxInFlightReads = Math.max(this.maxInFlightReads, this.held.length);
        if (this.held.length === 1) setImmediate(() => this.flushHeld());
        return;
      }
      case FXP.WRITE: {
        const hs = r.string();
        const offset = r.u64();
        const data = r.bytes();
        this.writes++;
        this.log.push({ type, handle: hs, offset, len: data.length });
        if (this.knobs.dropAfterWrites !== undefined && this.writes >= this.knobs.dropAfterWrites) return this.drop(255);
        const h = this.handles.get(hs)!;
        const cur = this.files.get(h.path)!;
        const next = Buffer.alloc(Math.max(cur.length, offset + data.length));
        cur.copy(next);
        data.copy(next, offset);
        this.files.set(h.path, next);
        return this.status(id, FX.OK, "Success");
      }
      case FXP.CLOSE: {
        const hs = r.string();
        this.log.push({ type, handle: hs });
        this.closedHandles.push(hs);
        this.handles.delete(hs);
        return this.status(id, FX.OK, "Success");
      }
      case FXP.READDIR: {
        const hs = r.string();
        const h = this.handles.get(hs)!;
        const names = [".", "..", ...this.childrenOf(h.path)];
        const from = h.listed ?? 0;
        if (from >= names.length) return this.status(id, FX.EOF, "EOF");
        const batch = names.slice(from, from + (this.knobs.dirBatch ?? 100));
        h.listed = from + batch.length;
        const w = new Writer().u32(id).u32(batch.length);
        for (const n of batch) {
          const full = n === "." || n === ".." ? h.path : join(h.path, n);
          w.string(n).string(`long ${n}`);
          if (this.dirs.has(full)) w.attrs({ permissions: 0o40755 });
          else w.attrs({ size: this.files.get(full)!.length, permissions: 0o100644 });
        }
        return this.send(FXP.NAME, w);
      }
      case FXP.MKDIR:
        r.attrs();
        if (this.exists(path!)) return this.status(id, FX.FAILURE, "Failure");
        this.dirs.add(path!);
        return this.status(id, FX.OK);
      case FXP.RMDIR:
        if (!this.dirs.has(path!)) return this.status(id, FX.NO_SUCH_FILE);
        if (this.childrenOf(path!).length) return this.status(id, FX.FAILURE, "Failure");
        this.dirs.delete(path!);
        return this.status(id, FX.OK);
      case FXP.REMOVE:
        if (!this.files.has(path!)) return this.status(id, FX.NO_SUCH_FILE);
        this.files.delete(path!);
        return this.status(id, FX.OK);
      case FXP.RENAME: {
        const to = r.string();
        if (this.exists(to)) return this.status(id, FX.FAILURE, "Failure");
        return this.move(id, path!, to);
      }
      case FXP.EXTENDED: {
        const name = r.string();
        this.log.push({ type, path: name });
        if (name !== "posix-rename@openssh.com" || !this.knobs.extensions?.some(([k]) => k === name)) {
          return this.status(id, FX.OP_UNSUPPORTED);
        }
        const from = r.string();
        const to = r.string();
        this.files.delete(to);
        return this.move(id, from, to);
      }
      default:
        return this.status(id, FX.OP_UNSUPPORTED);
    }
  }

  private attrsWithId(id: number, path: string): void {
    this.send(FXP.ATTRS, new Writer().u32(id).attrs(this.attrsOf(path)));
  }
  private newHandle(id: number, path: string, dir: boolean): void {
    const hs = `h${this.nextHandle++}`;
    this.handles.set(hs, { path, dir });
    this.send(FXP.HANDLE, new Writer().u32(id).string(hs));
  }
  private move(id: number, from: string, to: string): void {
    if (this.files.has(from)) {
      this.files.set(to, this.files.get(from)!);
      this.files.delete(from);
    } else if (this.dirs.has(from)) {
      this.dirs.add(to);
      this.dirs.delete(from);
    } else return this.status(id, FX.NO_SUCH_FILE);
    this.status(id, FX.OK);
  }
  private childrenOf(dir: string): string[] {
    const prefix = dir === "/" ? "/" : `${dir}/`;
    return [...this.files.keys(), ...this.dirs]
      .filter((p) => p !== dir && p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
      .map((p) => p.slice(prefix.length));
  }
}

function join(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

function bytes(n: number, seed = 7): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  return b;
}

async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "resolved";
  } catch (e) {
    assert.ok(e instanceof SftpError, String(e));
    return e.kind;
  }
}

test("open_says_version_3_and_reads_extensions", async () => {
  const s = new Server({ extensions: [["posix-rename@openssh.com", "1"]] });
  const c = await SftpClient.open(s.transport);
  assert.equal(await c.realpath("."), "/home/x");
  c.close();
  await c.closed;
});

test("readdir_takes_every_reply", async () => {
  const s = new Server({ dirBatch: 100 });
  s.dirs.add("/big");
  for (let i = 0; i < 5000; i++) s.files.set(`/big/f${i}`, Buffer.from("x"));
  s.dirs.add("/big/sub");
  const c = await SftpClient.open(s.transport);
  const list = await c.readdir("/big");
  assert.equal(list.length, 5001);
  assert.ok(!list.some((e) => e.name === "." || e.name === ".."));
  assert.deepEqual(list.find((e) => e.name === "sub")!.attrs, { isDirectory: true, isSymlink: false, permissions: 0o40755 });
  assert.deepEqual(list.find((e) => e.name === "f42")!.attrs, { isDirectory: false, isSymlink: false, size: 1, permissions: 0o100644 });
  assert.equal(s.handles.size, 0, "the folder's handle is closed");
  c.close();
});

test("read_file_asks_pieces_out_of_order_and_joins_them", async () => {
  const s = new Server({ reverseReads: true });
  const data = bytes(1024 * 1024 + 123);
  s.files.set("/f", data);
  const c = await SftpClient.open(s.transport);
  const seen: number[] = [];
  const got = await c.readFile("/f", { onProgress: (done, total) => seen.push(done, total ?? -1) });
  assert.ok(Buffer.from(got).equals(data));
  const reads = s.log.filter((l) => l.type === FXP.READ);
  assert.ok(reads.slice(0, -1).every((l) => l.len === 32768));
  assert.equal(reads.at(-1)!.len, 123, "the last piece is asked at its own size");
  assert.ok(s.maxInFlightReads > 1 && s.maxInFlightReads <= 16, `in flight ${s.maxInFlightReads}`);
  assert.equal(seen.at(-2), data.length);
  assert.equal(seen.at(-1), data.length);
  assert.equal(s.handles.size, 0);
  c.close();
});

test("read_file_whose_size_is_unknown_reads_to_eof", async () => {
  const s = new Server({ noSizeOnFstat: true });
  const data = bytes(100_000);
  s.files.set("/f", data);
  const c = await SftpClient.open(s.transport);
  assert.ok(Buffer.from(await c.readFile("/f")).equals(data));
  assert.equal((await c.readFile("/f", {})).length, data.length);
  s.files.set("/empty", Buffer.alloc(0));
  assert.equal((await c.readFile("/empty")).length, 0);
  c.close();
});

test("short_reads_are_asked_again", async () => {
  const s = new Server({ maxRead: 1000 });
  const data = bytes(70_000);
  s.files.set("/f", data);
  const c = await SftpClient.open(s.transport);
  assert.ok(Buffer.from(await c.readFile("/f")).equals(data));
  c.close();
});

test("write_file_writes_pieces_and_closes", async () => {
  const s = new Server();
  const c = await SftpClient.open(s.transport);
  const data = bytes(200_000);
  await c.writeFile("/w", data, { create: true, overwrite: false });
  assert.ok(s.files.get("/w")!.equals(data));
  assert.ok(s.log.filter((l) => l.type === FXP.WRITE).every((l) => l.len! <= 32768));
  await c.writeFile("/w", Buffer.from("short"), { create: false, overwrite: true });
  assert.equal(s.files.get("/w")!.toString(), "short", "an overwrite truncates");
  await c.writeFile("/empty", new Uint8Array(0), { create: true, overwrite: true });
  assert.equal(s.files.get("/empty")!.length, 0);
  assert.equal(await kindOf(c.writeFile("/nope", Buffer.from("x"), { create: false, overwrite: true })), "no-such-file");
  assert.equal(s.handles.size, 0);
  c.close();
});

test("write_file_refuses_an_existing_file_without_overwrite", async () => {
  const s = new Server();
  s.files.set("/e", Buffer.from("keep"));
  const c = await SftpClient.open(s.transport);
  const err = await c.writeFile("/e", Buffer.from("new"), { create: true, overwrite: false }).catch((e) => e);
  assert.ok(err instanceof SftpError);
  assert.equal(err.kind, "exists");
  assert.equal(err.path, "/e");
  assert.equal(s.files.get("/e")!.toString(), "keep");
  assert.equal(await kindOf(c.writeFile("/e", Buffer.from("n"), { create: false, overwrite: false })), "exists");
  c.close();
});

test("cancel_stops_asking_and_closes_the_handle", async () => {
  const s = new Server();
  const c = await SftpClient.open(s.transport);
  const ac = new AbortController();
  const data = bytes(4 * 1024 * 1024);
  const p = c.writeFile("/big", data, {
    create: true, overwrite: true, signal: ac.signal, onProgress: (done) => { if (done > 0) ac.abort(); },
  });
  assert.equal(await kindOf(p), "cancelled");
  const writes = s.log.filter((l) => l.type === FXP.WRITE).length;
  assert.ok(writes < data.length / 32768, `asked ${writes} pieces`);
  const close = s.log.findIndex((l) => l.type === FXP.CLOSE);
  assert.ok(close > 0, "the handle is closed");
  assert.ok(!s.log.slice(close).some((l) => l.type === FXP.WRITE), "nothing asked after the close");
  // A read cancelled before it starts asks nothing past the open.
  s.files.set("/r", data);
  const before = s.log.length;
  assert.equal(await kindOf(c.readFile("/r", { signal: AbortSignal.abort() })), "cancelled");
  assert.ok(!s.log.slice(before).some((l) => l.type === FXP.READ));
  assert.equal(s.handles.size, 0);
  // The connection is still good.
  assert.equal(await c.realpath("/r"), "/r");
  c.close();
});

test("dropped_mid_write_rejects_all_pending", async () => {
  const s = new Server({ dropAfterWrites: 5 });
  const c = await SftpClient.open(s.transport);
  s.knobs.silentOn = FXP.STAT; // a stat waiting when the connection goes
  const pending = c.stat("/x");
  const write = c.writeFile("/w", bytes(2 * 1024 * 1024), { create: true, overwrite: true });
  assert.equal(await kindOf(write), "connection-lost");
  assert.equal(await kindOf(pending), "connection-lost");
  await c.closed;
  assert.equal(await kindOf(c.stat("/x")), "connection-lost", "after the end, every call fails at once");
});

test("status_codes_map_to_kinds", async () => {
  const s = new Server({ denied: ["/secret"], unsupported: [FXP.RMDIR] });
  s.dirs.add("/d");
  s.files.set("/d/f", Buffer.from("x"));
  const c = await SftpClient.open(s.transport);
  assert.equal(await kindOf(c.stat("/missing")), "no-such-file");
  assert.equal(await kindOf(c.lstat("/secret")), "permission-denied");
  assert.equal(await kindOf(c.rmdir("/d")), "unsupported");
  assert.equal(await kindOf(c.mkdir("/d")), "exists", "a failure on a path that is there");
  assert.equal(await kindOf(c.remove("/d")), "no-such-file");
  s.knobs.unsupported = [];
  assert.equal(await kindOf(c.rmdir("/d")), "failure", "a folder not empty is a plain failure");
  const err = await c.stat("/missing").catch((e) => e);
  assert.match(err.message, /^sftp: stat \/missing: /);
  c.close();
});

test("mkdir_rmdir_remove_stat", async () => {
  const s = new Server();
  const c = await SftpClient.open(s.transport);
  await c.mkdir("/n");
  assert.deepEqual(await c.stat("/n"), { isDirectory: true, isSymlink: false, size: 0, permissions: 0o40755, mtime: 2 });
  await c.writeFile("/n/a", Buffer.from("a"), { create: true, overwrite: false });
  assert.deepEqual(await c.lstat("/n/a"), { isDirectory: false, isSymlink: false, size: 1, permissions: 0o100644, mtime: 2 });
  await c.remove("/n/a");
  await c.rmdir("/n");
  assert.equal(await kindOf(c.stat("/n")), "no-such-file");
  c.close();
});

test("rename_overwrite_without_the_extension_removes_first", async () => {
  const s = new Server();
  s.files.set("/a", Buffer.from("a"));
  s.files.set("/b", Buffer.from("b"));
  const c = await SftpClient.open(s.transport);
  assert.equal(await kindOf(c.rename("/a", "/b", { overwrite: false })), "exists");
  await c.rename("/a", "/b", { overwrite: true });
  const types = s.log.map((l) => l.type);
  assert.ok(types.lastIndexOf(FXP.REMOVE) < types.lastIndexOf(FXP.RENAME));
  assert.ok(!types.includes(FXP.EXTENDED));
  assert.equal(s.files.get("/b")!.toString(), "a");
  await c.rename("/b", "/c", { overwrite: true }); // no target: nothing to remove
  assert.equal(s.files.get("/c")!.toString(), "a");
  c.close();
});

test("rename_overwrite_with_the_extension_uses_it", async () => {
  const s = new Server({ extensions: [["posix-rename@openssh.com", "1"]] });
  s.files.set("/a", Buffer.from("a"));
  s.files.set("/b", Buffer.from("b"));
  const c = await SftpClient.open(s.transport);
  await c.rename("/a", "/b", { overwrite: true });
  assert.deepEqual(s.log.filter((l) => l.type === FXP.EXTENDED).map((l) => l.path), ["posix-rename@openssh.com"]);
  assert.ok(!s.log.some((l) => l.type === FXP.REMOVE));
  assert.equal(s.files.get("/b")!.toString(), "a");
  c.close();
});

test("no_answer_in_time_is_a_timeout", async () => {
  const s = new Server({ silentOn: FXP.STAT });
  const c = await SftpClient.open(s.transport, { timeoutMs: 50 });
  assert.equal(await kindOf(c.stat("/x")), "timeout");
  await c.closed; // a server that doesn't answer is given up: the connection ends
  const quiet = new Server({ noVersion: true });
  assert.equal(await kindOf(SftpClient.open(quiet.transport, { timeoutMs: 50 })), "timeout");
});

test("a_transport_that_ends_before_version_is_connection_lost", async () => {
  const s = new Server({ noVersion: true });
  setImmediate(() => s.drop(255));
  const err = await SftpClient.open(s.transport).catch((e) => e);
  assert.ok(err instanceof SftpError);
  assert.equal(err.kind, "connection-lost");
});

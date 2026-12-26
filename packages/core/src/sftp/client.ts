import type { Readable, Writable } from "node:stream";
import { FX, FXF, FXP, Framer, Reader, Writer, packet, type RawAttrs } from "./packets.ts";

// An SFTP version 3 client over any pair of streams: one `ssh -s sftp` process (transport.ts), or a test's.
// Requests carry ids and may be answered in any order; a transfer keeps up to WINDOW pieces asked at once.
// When the streams end, everything waiting fails with "connection-lost" and every later call fails at once:
// a client is used until it ends, and the caller opens a new one.

export interface SftpTransport {
  readonly input: Writable; // to the server
  readonly output: Readable; // from the server
  readonly ended: Promise<{ code: number | null; stderr: string }>;
  kill(): void;
}

export interface SftpAttrs {
  size?: number;
  mtime?: number;
  permissions?: number;
  isDirectory: boolean;
  isSymlink: boolean;
}

export type SftpErrorKind =
  | "no-such-file" | "permission-denied" | "exists" | "failure" | "unsupported"
  | "connection-lost" | "cancelled" | "timeout";

export class SftpError extends Error {
  readonly kind: SftpErrorKind;
  readonly path?: string;
  readonly detail?: string; // ssh's own last line, when the connection ended
  constructor(kind: SftpErrorKind, message: string, path?: string, detail?: string) {
    super(message);
    this.name = "SftpError";
    this.kind = kind;
    if (path !== undefined) this.path = path;
    if (detail !== undefined) this.detail = detail;
  }
}

export interface Transfer {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number | undefined) => void;
}

// 32 KiB is the piece every server must take (the draft's "at least 34000 bytes" a packet); 16 asked at once
// keeps a link of tens of milliseconds busy without queueing megabytes in the pipe.
const PIECE = 32768;
const WINDOW = 16;
const DEFAULT_TIMEOUT_MS = 60_000;
// After close() ends the server's input, ssh is given this long to go by itself before it is killed.
const CLOSE_GRACE_MS = 2000;

interface Answer {
  type: number;
  r: Reader;
}

interface Waiting {
  resolve(a: Answer): void;
  reject(e: SftpError): void;
  timer: NodeJS.Timeout;
  op: string;
  path?: string;
}

function toAttrs(a: RawAttrs): SftpAttrs {
  const type = (a.permissions ?? 0) & 0o170000;
  const out: SftpAttrs = { isDirectory: type === 0o040000, isSymlink: type === 0o120000 };
  if (a.size !== undefined) out.size = a.size;
  if (a.mtime !== undefined) out.mtime = a.mtime;
  if (a.permissions !== undefined) out.permissions = a.permissions;
  return out;
}

const STATUS_KIND: Record<number, SftpErrorKind> = {
  [FX.NO_SUCH_FILE]: "no-such-file",
  [FX.PERMISSION_DENIED]: "permission-denied",
  [FX.OP_UNSUPPORTED]: "unsupported",
  [FX.NO_CONNECTION]: "connection-lost",
  [FX.CONNECTION_LOST]: "connection-lost",
};

// ssh's last line worth reading: not its "** WARNING" banners, not an empty line.
function lastLine(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("**"));
  return lines.at(-1);
}

export class SftpClient {
  readonly closed: Promise<void>;
  readonly extensions: ReadonlyMap<string, string>;
  private readonly t: SftpTransport;
  private readonly timeoutMs: number;
  private readonly waiting = new Map<number, Waiting>();
  private readonly framer = new Framer();
  private nextId = 1;
  private gone: { cause: string; detail?: string } | undefined;
  private onVersion: ((r: Reader) => void) | undefined;
  private closedResolve!: () => void;
  private ext = new Map<string, string>();

  private constructor(t: SftpTransport, timeoutMs: number) {
    this.t = t;
    this.timeoutMs = timeoutMs;
    this.extensions = this.ext;
    this.closed = new Promise((r) => (this.closedResolve = r));
    t.input.on("error", () => {}); // a write after the end: the end itself is reported once, below
    t.output.on("error", () => {});
    t.output.on("data", (chunk: Buffer) => this.take(chunk));
    const ended = t.ended.then((e) => e, () => ({ code: null, stderr: "" }));
    t.output.on("end", () => {
      // ssh's stderr is read in full once it has gone; it is waited for a little, for the message.
      const late = new Promise<{ code: null; stderr: string }>((r) => setTimeout(() => r({ code: null, stderr: "" }), 500).unref());
      void Promise.race([ended, late]).then((e) => this.lose(e.code, e.stderr));
    });
    void ended.then((e) => this.lose(e.code, e.stderr));
  }

  // INIT, then VERSION 3 and the server's extensions. The transport is killed when this fails.
  static open(t: SftpTransport, opts: { timeoutMs?: number } = {}): Promise<SftpClient> {
    const c = new SftpClient(t, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    return new Promise<SftpClient>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new SftpError("timeout", `sftp: start: no answer in ${c.timeoutMs / 1000} s`));
        c.t.kill();
      }, c.timeoutMs);
      const fail = (e: SftpError) => {
        clearTimeout(timer);
        reject(e);
      };
      c.waiting.set(0, { resolve: () => {}, reject: fail, timer, op: "start" });
      c.onVersion = (r) => {
        clearTimeout(timer);
        c.waiting.delete(0);
        try {
          const version = r.u32();
          if (version !== 3) throw new SftpError("unsupported", `sftp: start: the server speaks version ${version}, not 3`);
          while (r.left() > 0) c.ext.set(r.string(), r.string());
          resolve(c);
        } catch (e) {
          reject(e instanceof SftpError ? e : new SftpError("failure", `sftp: start: ${(e as Error).message}`));
          c.t.kill();
        }
      };
      t.input.write(packet(FXP.INIT, new Writer().u32(3)));
    });
  }

  // Ends the server's input; ssh goes, or is killed after a grace. Calls waiting then fail as connection-lost.
  close(): void {
    if (this.gone) return;
    this.t.input.end();
    setTimeout(() => this.t.kill(), CLOSE_GRACE_MS).unref();
  }

  private take(chunk: Buffer): void {
    let packets;
    try {
      packets = this.framer.push(chunk);
    } catch (e) {
      this.lose(null, (e as Error).message);
      this.t.kill();
      return;
    }
    for (const p of packets) {
      const r = new Reader(p.body);
      if (p.type === FXP.VERSION) {
        this.onVersion?.(r);
        this.onVersion = undefined;
        continue;
      }
      if (p.body.length < 4) continue;
      const w = this.waiting.get(r.u32());
      if (!w) continue; // an answer to a request given up on
      this.waiting.delete(p.body.readUInt32BE(0));
      clearTimeout(w.timer);
      w.resolve({ type: p.type, r });
    }
  }

  private lose(code: number | null, stderr: string): void {
    if (!this.gone) {
      const line = lastLine(stderr);
      const cause = line ?? (code !== null && code !== 0 ? `ssh ended with code ${code}` : "the connection ended");
      this.gone = line === undefined ? { cause } : { cause, detail: line };
      for (const [id, w] of this.waiting) {
        clearTimeout(w.timer);
        this.waiting.delete(id);
        w.reject(this.lostError(w.op, w.path));
      }
    }
    this.closedResolve();
  }

  private lostError(op: string, path?: string): SftpError {
    return new SftpError("connection-lost", `sftp: ${op}: ${this.gone!.cause}`, path, this.gone!.detail);
  }

  private request(type: number, op: string, path: string | undefined, fields: (w: Writer) => Writer): Promise<Answer> {
    if (this.gone) return Promise.reject(this.lostError(op, path));
    const id = this.nextId;
    this.nextId = this.nextId >= 0xffffffff ? 1 : this.nextId + 1;
    return new Promise<Answer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new SftpError("timeout", `sftp: ${op}: no answer in ${this.timeoutMs / 1000} s`, path));
        this.t.kill(); // a server that doesn't answer one request is given up: the rest fail as connection-lost
      }, this.timeoutMs);
      const w: Waiting = { resolve, reject, timer, op };
      if (path !== undefined) w.path = path;
      this.waiting.set(id, w);
      this.t.input.write(packet(type, fields(new Writer().u32(id))));
    });
  }

  // r stands after the STATUS's code.
  private statusError(code: number, r: Reader, op: string, path?: string): SftpError {
    let msg = "";
    try {
      msg = r.string();
    } catch {
      // a STATUS without its message: the code says enough
    }
    const kind = STATUS_KIND[code] ?? "failure";
    return new SftpError(kind, `sftp: ${op}: ${msg || `status ${code}`}`, path);
  }

  // The answer of the wanted type, or the server's STATUS as an error. want STATUS means "OK".
  private async call(type: number, want: number, op: string, path: string | undefined, fields: (w: Writer) => Writer): Promise<Reader> {
    const a = await this.request(type, op, path, fields);
    if (a.type === FXP.STATUS) {
      const code = a.r.u32();
      if (want === FXP.STATUS && code === FX.OK) return a.r;
      throw this.statusError(code, a.r, op, path);
    }
    if (a.type !== want) throw new SftpError("failure", `sftp: ${op}: an answer of type ${a.type}`, path);
    return a.r;
  }

  // A plain FAILURE where the path is there after all is "exists": SFTP v3 has no code of its own for it, and
  // OpenSSH's servers (Windows' too) answer an O_EXCL open, a MKDIR or a RENAME onto something there that way.
  private async refineExists(e: unknown, path: string, op: string): Promise<never> {
    if (e instanceof SftpError && e.kind === "failure") {
      const there = await this.lstat(path).then(() => true, () => false);
      if (there) throw new SftpError("exists", `sftp: ${op}: ${path} is there already`, path);
    }
    throw e;
  }

  private closeHandle(h: Buffer, op: string, path: string): Promise<unknown> {
    return this.call(FXP.CLOSE, FXP.STATUS, op, path, (w) => w.string(h));
  }

  async realpath(path: string): Promise<string> {
    const r = await this.call(FXP.REALPATH, FXP.NAME, `realpath ${path}`, path, (w) => w.string(path));
    if (r.u32() < 1) throw new SftpError("failure", `sftp: realpath ${path}: no name in the answer`, path);
    return r.string();
  }

  async stat(path: string): Promise<SftpAttrs> {
    return toAttrs((await this.call(FXP.STAT, FXP.ATTRS, `stat ${path}`, path, (w) => w.string(path))).attrs());
  }

  async lstat(path: string): Promise<SftpAttrs> {
    return toAttrs((await this.call(FXP.LSTAT, FXP.ATTRS, `lstat ${path}`, path, (w) => w.string(path))).attrs());
  }

  async readdir(path: string): Promise<{ name: string; attrs: SftpAttrs }[]> {
    const op = `list ${path}`;
    const h = (await this.call(FXP.OPENDIR, FXP.HANDLE, op, path, (w) => w.string(path))).bytes();
    const out: { name: string; attrs: SftpAttrs }[] = [];
    try {
      for (;;) {
        const a = await this.request(FXP.READDIR, op, path, (w) => w.string(h));
        if (a.type === FXP.STATUS) {
          const code = a.r.u32();
          if (code === FX.EOF) break;
          throw this.statusError(code, a.r, op, path);
        }
        if (a.type !== FXP.NAME) throw new SftpError("failure", `sftp: ${op}: an answer of type ${a.type}`, path);
        const n = a.r.u32();
        for (let i = 0; i < n; i++) {
          const name = a.r.string();
          a.r.bytes(); // the long name, ls's line: not read
          const attrs = toAttrs(a.r.attrs());
          if (name !== "." && name !== "..") out.push({ name, attrs });
        }
      }
    } finally {
      await this.closeHandle(h, op, path).catch(() => {});
    }
    return out;
  }

  async readFile(path: string, t: Transfer = {}): Promise<Uint8Array> {
    const op = `read ${path}`;
    const h = (await this.call(FXP.OPEN, FXP.HANDLE, op, path, (w) => w.string(path).u32(FXF.READ).attrs({}))).bytes();
    let size: number | undefined;
    try {
      size = (await this.call(FXP.FSTAT, FXP.ATTRS, op, path, (w) => w.string(h))).attrs().size;
    } catch (e) {
      if (!(e instanceof SftpError) || e.kind === "connection-lost" || e.kind === "timeout") throw e;
      // no size: read to the end
    }
    const pieces = new Map<number, Buffer>();
    const again: [number, number][] = []; // the rest of a short answer, asked again first
    let eofAt = Infinity;
    let next = 0;
    let done = 0;
    let failure: unknown;
    const inflight = new Set<Promise<void>>();
    const nextRange = (): [number, number] | undefined => {
      while (again.length) {
        const r = again.shift()!;
        if (r[0] < eofAt) return r;
      }
      const end = Math.min(size ?? Infinity, eofAt);
      if (next >= end) return undefined;
      const len = size === undefined ? PIECE : Math.min(PIECE, size - next);
      const r: [number, number] = [next, len];
      next += len;
      return r;
    };
    const ask = ([off, len]: [number, number]) => {
      const p = this.request(FXP.READ, op, path, (w) => w.string(h).u64(off).u32(len))
        .then((a) => {
          if (a.type === FXP.STATUS) {
            const code = a.r.u32();
            if (code !== FX.EOF) throw this.statusError(code, a.r, op, path);
            eofAt = Math.min(eofAt, off);
            return;
          }
          if (a.type !== FXP.DATA) throw new SftpError("failure", `sftp: ${op}: an answer of type ${a.type}`, path);
          const data = a.r.bytes();
          if (data.length === 0) {
            eofAt = Math.min(eofAt, off);
            return;
          }
          pieces.set(off, data.subarray(0, len));
          done += Math.min(data.length, len);
          if (data.length < len) again.push([off + data.length, len - data.length]);
          t.onProgress?.(done, size);
        })
        .catch((e) => {
          failure ??= e;
        })
        .finally(() => inflight.delete(p));
      inflight.add(p);
    };
    for (;;) {
      while (failure === undefined && !t.signal?.aborted && inflight.size < WINDOW) {
        const r = nextRange();
        if (!r) break;
        ask(r);
      }
      if (inflight.size === 0) break;
      await Promise.race(inflight);
    }
    await this.closeHandle(h, op, path).catch(() => {});
    if (failure !== undefined) throw failure;
    if (t.signal?.aborted) throw new SftpError("cancelled", `sftp: ${op}: cancelled`, path);
    const total = Math.min(size ?? Infinity, eofAt);
    const out = Buffer.alloc(Number.isFinite(total) ? total : 0);
    for (const [off, b] of pieces) if (off < out.length) b.copy(out, off, 0, Math.min(b.length, out.length - off));
    return out;
  }

  // create and overwrite as VS Code means them: create a file not there, overwrite one that is.
  async writeFile(
    path: string,
    data: Uint8Array,
    opts: { create: boolean; overwrite: boolean } & Transfer,
  ): Promise<void> {
    const op = `write ${path}`;
    if (!opts.create && !opts.overwrite) {
      await this.lstat(path);
      throw new SftpError("exists", `sftp: ${op}: ${path} is there already`, path);
    }
    const flags = FXF.WRITE | (opts.create ? FXF.CREAT : 0) | (opts.overwrite ? FXF.TRUNC : FXF.EXCL);
    let h: Buffer;
    try {
      h = (await this.call(FXP.OPEN, FXP.HANDLE, op, path, (w) => w.string(path).u32(flags).attrs({}))).bytes();
    } catch (e) {
      return this.refineExists(e, path, op);
    }
    let next = 0;
    let done = 0;
    let failure: unknown;
    const inflight = new Set<Promise<void>>();
    for (;;) {
      while (failure === undefined && !opts.signal?.aborted && inflight.size < WINDOW && next < data.length) {
        const off = next;
        const piece = data.subarray(off, off + PIECE);
        next += piece.length;
        const p = this.call(FXP.WRITE, FXP.STATUS, op, path, (w) => w.string(h).u64(off).string(piece))
          .then(() => {
            done += piece.length;
            opts.onProgress?.(done, data.length);
          })
          .catch((e) => {
            failure ??= e;
          })
          .finally(() => inflight.delete(p));
        inflight.add(p);
      }
      if (inflight.size === 0) break;
      await Promise.race(inflight);
    }
    const closing = this.closeHandle(h, op, path);
    if (failure !== undefined) {
      await closing.catch(() => {});
      throw failure;
    }
    if (opts.signal?.aborted) {
      await closing.catch(() => {});
      throw new SftpError("cancelled", `sftp: ${op}: cancelled`, path);
    }
    await closing; // the server may report a failed write only at the close
  }

  async mkdir(path: string): Promise<void> {
    const op = `make the folder ${path}`;
    await this.call(FXP.MKDIR, FXP.STATUS, op, path, (w) => w.string(path).attrs({})).catch((e) => this.refineExists(e, path, op));
  }

  async rmdir(path: string): Promise<void> {
    await this.call(FXP.RMDIR, FXP.STATUS, `remove the folder ${path}`, path, (w) => w.string(path));
  }

  async remove(path: string): Promise<void> {
    await this.call(FXP.REMOVE, FXP.STATUS, `remove ${path}`, path, (w) => w.string(path));
  }

  // With overwrite: posix-rename@openssh.com when the server offers it (one step), else the target removed first
  // (v3's RENAME refuses a target that is there). Without: v3's RENAME, which refuses it.
  async rename(from: string, to: string, opts: { overwrite: boolean }): Promise<void> {
    const op = `rename ${from} to ${to}`;
    if (opts.overwrite && this.ext.has("posix-rename@openssh.com")) {
      await this.call(FXP.EXTENDED, FXP.STATUS, op, from, (w) => w.string("posix-rename@openssh.com").string(from).string(to));
      return;
    }
    if (opts.overwrite) {
      await this.remove(to).catch((e) => {
        if (!(e instanceof SftpError && e.kind === "no-such-file")) throw e;
      });
    }
    await this.call(FXP.RENAME, FXP.STATUS, op, from, (w) => w.string(from).string(to)).catch((e) => this.refineExists(e, to, op));
  }
}

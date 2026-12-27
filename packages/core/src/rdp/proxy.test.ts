import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { connect as realTlsConnect, TLSSocket, type ConnectionOptions } from "node:tls";
import { WebSocket } from "ws";
import { decodeError, decodeResponse, encodeRequest, type CleanPathErrorBody } from "./cleanpath.ts";
import { openPort } from "./port.ts";
import { startProxy, type ProxyEnd, type RdpProxy } from "./proxy.ts";
import { selfSigned, type TestCert } from "./testcert.ts";

// An X.224 connection request and the server's confirm (TLS chosen), as TPKT packets.
const X224_REQUEST = Buffer.from("0300000b06e00000000000", "hex");
const X224_CONFIRM = Buffer.from("030000130ed000001234000200080001000000", "hex");

interface FakeServer {
  port: number;
  connections: number;
  x224: Buffer[];
  app: Buffer[]; // what arrived inside TLS
  close(): void;
}

// A fake RDP server: it reads one TPKT packet, answers the confirm, upgrades to TLS with the certificate and then
// echoes (or, with endAfterFirst, ends the connection after the first bytes).
async function fakeServer(cert: TestCert, endAfterFirst = false): Promise<FakeServer> {
  const sockets = new Set<Socket>();
  const seen = { connections: 0, x224: [] as Buffer[], app: [] as Buffer[] };
  const server: Server = createServer((sock) => {
    seen.connections++;
    sockets.add(sock);
    sock.on("error", () => {});
    let got = Buffer.alloc(0);
    const onData = (d: Buffer) => {
      got = Buffer.concat([got, d]);
      if (got.length < 4 || got.length < got.readUInt16BE(2)) return;
      sock.off("data", onData);
      seen.x224.push(got);
      sock.write(X224_CONFIRM);
      const t = new TLSSocket(sock, { isServer: true, key: cert.keyPem, cert: cert.certPem });
      t.on("error", () => {});
      t.on("data", (b: Buffer) => {
        seen.app.push(b);
        if (endAfterFirst) t.end();
        else t.write(b);
      });
    };
    sock.on("data", onData);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: (server.address() as AddressInfo).port,
    get connections() {
      return seen.connections;
    },
    x224: seen.x224,
    app: seen.app,
    close() {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

interface Client {
  ws: WebSocket;
  first: Promise<Buffer>; // the proxy's first message
  next(): Promise<Buffer>; // the next one after it
  closed: Promise<void>;
}

async function client(proxy: RdpProxy, token = proxy.token, destination = "web-1.example.test:3389"): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/`);
  const queue: Buffer[] = [];
  const waiting: ((b: Buffer) => void)[] = [];
  ws.on("message", (d: Buffer) => {
    const w = waiting.shift();
    if (w) w(d);
    else queue.push(d);
  });
  const next = () => new Promise<Buffer>((resolve) => (queue.length > 0 ? resolve(queue.shift()!) : waiting.push(resolve)));
  const closed = new Promise<void>((r) => ws.once("close", () => r()));
  ws.on("error", () => {});
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(encodeRequest({ destination, proxyAuth: token, x224: X224_REQUEST }));
  return { ws, first: next(), next, closed };
}

// The proxy's listener answers no more.
async function refused(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => {
      s.destroy();
      resolve(false);
    });
    s.once("error", () => resolve(true));
  });
}

function opener(server: FakeServer) {
  return () => openPort({ kind: "tcp", host: "127.0.0.1", port: server.port });
}

const failed = (e: ProxyEnd) => (e.kind === "failed" ? e : assert.fail(`not failed: ${JSON.stringify(e)}`));

test("a_session_passes_bytes_both_ways", async () => {
  const cert = selfSigned();
  const server = await fakeServer(cert);
  const proxy = await startProxy({ open: opener(server), kept: cert.sha256, keep: () => assert.fail("kept again") });
  assert.match(proxy.token, /^[0-9a-f]{64}$/);
  const c = await client(proxy);
  const res = decodeResponse(await c.first);
  assert.deepEqual(Buffer.from(res.x224), X224_CONFIRM);
  assert.deepEqual(Buffer.from(res.chain[0]!), cert.der);
  assert.deepEqual(server.x224, [X224_REQUEST]);
  c.ws.send(Buffer.from("hello"));
  assert.equal((await c.next()).toString(), "hello");
  assert.equal(Buffer.concat(server.app).toString(), "hello");
  c.ws.close();
  assert.deepEqual(await proxy.ended, { kind: "closed", by: "client" });
  server.close();
});

test("the_client_named_destination_is_ignored", async () => {
  const cert = selfSigned();
  const server = await fakeServer(cert);
  const proxy = await startProxy({ open: opener(server), kept: undefined, keep: () => {} });
  // A destination that resolves nowhere: the proxy opens only the way it was started with.
  const c = await client(proxy, proxy.token, "elsewhere.invalid:1");
  decodeResponse(await c.first);
  assert.equal(server.connections, 1);
  proxy.close();
  await c.closed;
  assert.deepEqual(await proxy.ended, { kind: "closed", by: "client" });
  server.close();
});

test("wrong_token_is_refused", async () => {
  let opened = 0;
  const proxy = await startProxy({
    open: async () => {
      opened++;
      throw new Error("not to be opened");
    },
    kept: undefined,
    keep: () => {},
  });
  const c = await client(proxy, "0".repeat(64));
  const err: CleanPathErrorBody = decodeError(await c.first);
  assert.equal(err.httpStatus, 401);
  await c.closed;
  const end = failed(await proxy.ended);
  assert.equal(end.stage, "token");
  assert.equal(opened, 0);
  assert.ok(await refused(proxy.port));
});

test("second_client_is_refused", async () => {
  const cert = selfSigned();
  const server = await fakeServer(cert);
  const proxy = await startProxy({ open: opener(server), kept: cert.sha256, keep: () => {} });
  const c = await client(proxy);
  decodeResponse(await c.first);
  await assert.rejects(client(proxy));
  assert.ok(await refused(proxy.port));
  // The first goes on.
  c.ws.send(Buffer.from("still"));
  assert.equal((await c.next()).toString(), "still");
  proxy.close();
  await proxy.ended;
  server.close();
});

test("silent_client_times_out", async () => {
  const proxy = await startProxy({ open: async () => assert.fail("opened"), kept: undefined, keep: () => {}, waitMs: 300 });
  const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/`);
  ws.on("error", () => {});
  const closed = new Promise<void>((r) => ws.once("close", () => r()));
  await closed;
  const end = failed(await proxy.ended);
  assert.equal(end.stage, "request");
  assert.match(end.cause, /no first message/);
  assert.ok(await refused(proxy.port));
});

test("a_plain_request_is_refused", async () => {
  const proxy = await startProxy({ open: async () => assert.fail("opened"), kept: undefined, keep: () => {} });
  const res = await fetch(`http://127.0.0.1:${proxy.port}/`);
  assert.equal(res.status, 426);
  const end = failed(await proxy.ended);
  assert.equal(end.stage, "request");
  assert.ok(await refused(proxy.port));
});

test("first_connection_keeps_the_fingerprint", async () => {
  const cert = selfSigned();
  const server = await fakeServer(cert);
  const kept: string[] = [];
  const proxy = await startProxy({ open: opener(server), kept: undefined, keep: (h) => kept.push(h) });
  const c = await client(proxy);
  decodeResponse(await c.first);
  assert.deepEqual(kept, [cert.sha256]);
  proxy.close();
  await proxy.ended;
  server.close();
});

test("changed_fingerprint_ends_before_any_byte_of_the_client_is_forwarded", async () => {
  const cert = selfSigned();
  const before = selfSigned();
  const server = await fakeServer(cert);
  const proxy = await startProxy({ open: opener(server), kept: before.sha256, keep: () => assert.fail("kept") });
  const c = await client(proxy);
  // Bytes sent at once after the request, before any answer: none may reach the server.
  c.ws.send(Buffer.from("the account"));
  const err = decodeError(await c.first);
  assert.equal(err.code, 16384);
  await c.closed;
  const end = failed(await proxy.ended);
  assert.equal(end.stage, "fingerprint");
  assert.equal(end.seen, cert.sha256);
  assert.equal(end.kept, before.sha256);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(server.app, []);
  assert.ok(await refused(proxy.port));
  server.close();
});

test("upstream_end_closes_the_client_and_the_listener", async () => {
  const cert = selfSigned();
  const server = await fakeServer(cert, true);
  const proxy = await startProxy({ open: opener(server), kept: cert.sha256, keep: () => {} });
  const c = await client(proxy);
  decodeResponse(await c.first);
  c.ws.send(Buffer.from("bye"));
  await c.closed;
  assert.deepEqual(await proxy.ended, { kind: "closed", by: "server" });
  assert.ok(await refused(proxy.port));
  server.close();
});

test("way_in_that_fails_says_its_stage", async () => {
  // A port with nothing behind it.
  const gone = createServer();
  await new Promise<void>((r) => gone.listen(0, "127.0.0.1", r));
  const port = (gone.address() as AddressInfo).port;
  await new Promise((r) => gone.close(r));
  const proxy = await startProxy({
    open: () => openPort({ kind: "tcp", host: "127.0.0.1", port }),
    kept: undefined,
    keep: () => {},
  });
  const c = await client(proxy);
  assert.equal(decodeError(await c.first).code, 103);
  const end = failed(await proxy.ended);
  assert.equal(end.stage, "way-in");
  assert.match(end.cause, /ECONNREFUSED/);
});

test("a_server_that_is_no_rdp_server_fails_at_x224", async () => {
  const quiet = createServer((s) => s.end());
  await new Promise<void>((r) => quiet.listen(0, "127.0.0.1", r));
  const port = (quiet.address() as AddressInfo).port;
  const proxy = await startProxy({ open: () => openPort({ kind: "tcp", host: "127.0.0.1", port }), kept: undefined, keep: () => {} });
  const c = await client(proxy);
  assert.equal(decodeError(await c.first).code, 2);
  assert.equal(failed(await proxy.ended).stage, "x224");
  quiet.close();
});

test("works_over_a_command_as_over_a_socket", async () => {
  const cert = selfSigned();
  const server = await fakeServer(cert);
  // A relay: its stdin and stdout are the connection to the server.
  const relay =
    `"${process.execPath}" -e "const s=require('node:net').connect(${server.port},'127.0.0.1');` +
    `process.stdin.pipe(s).pipe(process.stdout)"`;
  const proxy = await startProxy({
    open: () => openPort({ kind: "command", command: relay }, { stderr: () => {} }),
    kept: cert.sha256,
    keep: () => {},
  });
  const c = await client(proxy);
  const res = decodeResponse(await c.first);
  assert.deepEqual(Buffer.from(res.chain[0]!), cert.der);
  c.ws.send(Buffer.from("through the relay"));
  assert.equal((await c.next()).toString(), "through the relay");
  c.ws.close();
  assert.deepEqual(await proxy.ended, { kind: "closed", by: "client" });
  server.close();
});

// Electron's TLS (BoringSSL, VS Code's own Node) refuses a server certificate whose key usage has no digital
// signature under a signed key exchange: a Windows host's own certificate. The proxy opens the way in again and
// offers RSA key exchange on TLS 1.2 alone, once. The fake server's certificate is ECDSA, so the second attempt's
// options are recorded and the handshake made with the defaults.
test("a_certificate_with_no_signature_usage_is_tried_again_with_rsa_key_exchange", async () => {
  const cert = selfSigned();
  const server = await fakeServer(cert);
  const calls: ConnectionOptions[] = [];
  const notes: string[] = [];
  const tlsConnect: typeof realTlsConnect = ((opts: ConnectionOptions) => {
    calls.push(opts);
    if (calls.length === 1) {
      const t = new TLSSocket(new Duplex({ read() {}, write(_c, _e, cb) { cb(); } }));
      setImmediate(() => t.emit("error", Object.assign(new Error("KEY_USAGE_BIT_INCORRECT"), { code: "ERR_SSL_KEY_USAGE_BIT_INCORRECT" })));
      return t;
    }
    return realTlsConnect({ socket: opts.socket, rejectUnauthorized: false });
  }) as typeof realTlsConnect;
  const proxy = await startProxy({ open: opener(server), kept: cert.sha256, keep: () => {}, tlsConnect, note: (l) => notes.push(l) });
  const c = await client(proxy);
  decodeResponse(await c.first);
  assert.equal(server.connections, 2);
  assert.deepEqual(server.x224, [X224_REQUEST, X224_REQUEST]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.ciphers, undefined);
  assert.equal(calls[1]!.maxVersion, "TLSv1.2");
  assert.doesNotMatch(String(calls[1]!.ciphers), /ECDHE|DHE/);
  assert.match(notes.join("\n"), /RSA key exchange/);
  c.ws.send(Buffer.from("after the second try"));
  assert.equal((await c.next()).toString(), "after the second try");
  c.ws.close();
  await proxy.ended;
  server.close();
});

// A TLS socket whose handshake failed still hears what comes after: closing the way in under it forwards the
// stream's AbortError to it, when Node's own listener may be gone, and an error nobody hears is thrown.
test("a_failed_handshake_keeps_its_error_listener", async () => {
  const cert = selfSigned();
  const server = await fakeServer(cert);
  let t: TLSSocket | undefined;
  let before = 0;
  const tlsConnect: typeof realTlsConnect = (() => {
    t = new TLSSocket(new Duplex({ read() {}, write(_c, _e, cb) { cb(); } }));
    before = t.listenerCount("error");
    setImmediate(() => t!.emit("error", Object.assign(new Error("the handshake"), { code: "ERR_SSL_WRONG_VERSION_NUMBER" })));
    return t;
  }) as typeof realTlsConnect;
  const proxy = await startProxy({ open: opener(server), kept: cert.sha256, keep: () => {}, tlsConnect });
  const c = await client(proxy);
  const end = await proxy.ended;
  assert.equal(end.kind, "failed");
  assert.ok(t!.listenerCount("error") > before, "the proxy no longer listens on the TLS socket");
  c.ws.terminate();
  server.close();
});

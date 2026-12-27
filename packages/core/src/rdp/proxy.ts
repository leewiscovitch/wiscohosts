import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";
import { connect as nodeTlsConnect, type TLSSocket } from "node:tls";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { CleanPathError, decodeRequest, encodeError, encodeResponse, type CleanPathErrorBody } from "./cleanpath.ts";

// The desktop's proxy: IronRDP's web client speaks RDCleanPath over a WebSocket to it, it speaks RDP to the host.
//   1. listen on 127.0.0.1 at a free port; the first TCP connection is the only one (the listener closes)
//   2. that connection's first WebSocket message is a request whose proxy auth is the token; the destination it
//      names is ignored (the way in is the one the proxy was started with)
//   3. open() the way in; write the request's X.224; read one TPKT packet back (the server's confirm)
//   4. TLS over that stream, no CA check (a Windows host's certificate is its own). Electron's TLS (BoringSSL: VS
//      Code's Node) refuses a certificate whose key usage has no digital signature under a signed key exchange,
//      which a Windows host's own certificate is; on that one error the way in is opened again, the X.224 request
//      sent again, and TLS 1.2 with RSA key exchange alone offered (no forward secrecy: the price of a host's
//      default certificate; a certificate that allows signatures never gets here). The certificate's SHA-256
//      against the kept one: changed, the end, and nothing of the client's is forwarded; none kept, keep() it
//   5. the response (the X.224 confirm, the chain, the server's address), then bytes both ways
// Any failure answers the client with an RDCleanPath error and ends; any end closes the client, the stream, the
// way in's children and the listener. The token is never logged.

export type ProxyEnd =
  | { kind: "closed"; by: "client" | "server" }
  | {
      kind: "failed";
      stage: "token" | "request" | "way-in" | "x224" | "tls" | "fingerprint";
      cause: string;
      seen?: string;
      kept?: string;
    };

export interface RdpProxy {
  port: number;
  token: string;
  ended: Promise<ProxyEnd>;
  close(): void;
}

export interface ProxyOptions {
  open: () => Promise<{ stream: Duplex; close(): void }>;
  kept: string | undefined;
  keep: (sha256: string) => void;
  waitMs?: number; // for the first message; 10 000
  answerMs?: number; // for the server's X.224 confirm and the TLS handshake; 20 000
  note?: (line: string) => void; // the operator's lines (the RSA key exchange's second try)
  tlsConnect?: typeof nodeTlsConnect; // for the tests
}

// RSA key exchange only (the names OpenSSL and BoringSSL share): the server's key decrypts, it signs nothing.
const RSA_KEY_EXCHANGE = "AES256-GCM-SHA384:AES128-GCM-SHA256:AES256-SHA:AES128-SHA";
const KEY_USAGE = "ERR_SSL_KEY_USAGE_BIT_INCORRECT";

// RDCleanPath's codes (ironrdp-rdcleanpath): 1 general, 2 negotiation, 103 target unreachable, 105 TLS handshake
// failed; 16384 is the first of the implementation-specific ones, here "the server's certificate changed".
const GENERAL = 1;
const NEGOTIATION = 2;
const UNREACHABLE = 103;
const TLS_FAILED = 105;
export const CERTIFICATE_CHANGED = 16384;

const SEND_HIGH_WATER = 4 * 1024 * 1024;

function buf(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function sameToken(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  // Compared in constant time; a length that differs is compared against itself so the time is the same.
  return timingSafeEqual(a.length === b.length ? a : b, b) && a.length === b.length;
}

function seconds(ms: number): string {
  return `${Math.round(ms / 100) / 10} s`;
}

// One TPKT packet off the stream (version 3, a big-endian length of the whole); what came after it is put back.
function readTpkt(stream: Duplex, ms: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let got = Buffer.alloc(0);
    const done = (e?: Error, packet?: Buffer) => {
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("error", onError);
      stream.off("end", onEnd);
      stream.off("close", onEnd);
      if (e) reject(e);
      else resolve(packet!);
    };
    const onData = (d: Buffer) => {
      got = Buffer.concat([got, d]);
      if (got[0] !== 3) return done(new Error("the server's answer is no TPKT packet"));
      if (got.length < 4) return;
      const need = got.readUInt16BE(2);
      if (need < 7) return done(new Error("the server's answer is too short to be X.224"));
      if (got.length < need) return;
      stream.pause();
      if (got.length > need) stream.unshift(got.subarray(need));
      done(undefined, got.subarray(0, need));
    };
    const onError = (e: Error) => done(e);
    const onEnd = () => done(new Error("the way in ended before the server answered"));
    const timer = setTimeout(() => done(new Error(`no answer from the server in ${seconds(ms)}`)), ms);
    stream.on("data", onData);
    stream.once("error", onError);
    stream.once("end", onEnd);
    stream.once("close", onEnd);
  });
}

function upgrade(stream: Duplex, ms: number, connect: typeof nodeTlsConnect, rsaOnly: boolean): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const up = connect({
      socket: stream as Socket,
      rejectUnauthorized: false,
      ...(rsaOnly ? { ciphers: RSA_KEY_EXCHANGE, maxVersion: "TLSv1.2" as const } : {}),
    });
    const timer = setTimeout(() => {
      up.destroy();
      reject(new Error(`no TLS handshake in ${seconds(ms)}`));
    }, ms);
    up.once("secureConnect", () => {
      clearTimeout(timer);
      resolve(up);
    });
    // Kept for the socket's life: after a failed handshake, closing the way in under it forwards the stream's
    // AbortError here, and an error with no listener is thrown. A second reject is a no-op.
    up.on("error", (e: Error) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

// The server's chain as it sent it, its leaf first.
function chainOf(up: TLSSocket): Buffer[] {
  const chain: Buffer[] = [];
  const seen = new Set<string>();
  let c = up.getPeerCertificate(true);
  while (c && c.raw && !seen.has(c.fingerprint256)) {
    chain.push(c.raw);
    seen.add(c.fingerprint256);
    c = c.issuerCertificate;
  }
  return chain;
}

export async function startProxy(opts: ProxyOptions): Promise<RdpProxy> {
  const token = randomBytes(32).toString("hex");
  const waitMs = opts.waitMs ?? 10_000;
  const answerMs = opts.answerMs ?? 20_000;

  let finished = false;
  let resolveEnded!: (e: ProxyEnd) => void;
  const ended = new Promise<ProxyEnd>((r) => (resolveEnded = r));
  let client: WebSocket | undefined;
  let raw: Socket | undefined;
  let way: { stream: Duplex; close(): void } | undefined;
  let up: TLSSocket | undefined;
  let firstTimer: NodeJS.Timeout | undefined;

  const http = createServer();
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });

  const stopListening = () => {
    if (http.listening) http.close();
  };

  const finish = (end: ProxyEnd) => {
    if (finished) return;
    finished = true;
    clearTimeout(firstTimer);
    stopListening();
    up?.destroy();
    way?.close();
    if (client !== undefined) {
      if (client.readyState === client.OPEN) client.close(end.kind === "closed" ? 1000 : 1011);
      // A client that doesn't answer the close is cut after a moment.
      setTimeout(() => client?.terminate(), 1000).unref();
    }
    raw?.destroy();
    http.closeAllConnections?.();
    resolveEnded(end);
  };

  const fail = (
    stage: Extract<ProxyEnd, { kind: "failed" }>["stage"],
    cause: string,
    answer: CleanPathErrorBody | undefined,
    extra: { seen?: string; kept?: string } = {},
  ) => {
    if (finished) return;
    if (answer !== undefined && client?.readyState === client?.OPEN) client!.send(encodeError(answer));
    finish({ kind: "failed", stage, cause, ...extra });
  };

  // The steps after the first message; later messages wait in `pending` until the bytes pass.
  const pending: Buffer[] = [];
  let passing = false;

  const begin = async (first: Buffer) => {
    let x224: Uint8Array;
    try {
      const req = decodeRequest(first);
      if (!sameToken(req.proxyAuth, token)) return fail("token", "a wrong token", { code: GENERAL, httpStatus: 401 });
      if (req.preconnectionBlob !== undefined) {
        return fail("request", "a preconnection blob, which hostx doesn't take", { code: GENERAL, httpStatus: 400 });
      }
      x224 = req.x224;
    } catch (e) {
      const why = e instanceof CleanPathError ? e.message : String(e);
      return fail("request", why, { code: GENERAL, httpStatus: 400 });
    }

    let confirm: Buffer | undefined;
    for (const rsaOnly of [false, true]) {
      try {
        way = await opts.open();
      } catch (e) {
        return fail("way-in", (e as Error).message, { code: UNREACHABLE });
      }
      if (finished) return way.close();
      way.stream.on("error", () => {});

      try {
        way.stream.write(x224);
        confirm = await readTpkt(way.stream, answerMs);
      } catch (e) {
        return fail("x224", (e as Error).message, { code: NEGOTIATION });
      }
      if (finished) return;

      try {
        up = await upgrade(way.stream, answerMs, opts.tlsConnect ?? nodeTlsConnect, rsaOnly);
        break;
      } catch (e) {
        const err = e as NodeJS.ErrnoException;
        if (err.code === KEY_USAGE && !rsaOnly && !finished) {
          opts.note?.("the host's certificate allows no signature: TLS 1.2 with RSA key exchange, on a new way in");
          way.close();
          way = undefined;
          continue;
        }
        return fail("tls", err.code ? `${err.code}: ${err.message}` : err.message, { code: TLS_FAILED });
      }
    }
    if (up === undefined || confirm === undefined || way === undefined) return fail("tls", "no TLS handshake", { code: TLS_FAILED });
    if (finished) return up.destroy();
    up.on("error", () => {});

    const chain = chainOf(up);
    if (chain.length === 0) return fail("tls", "the server sent no certificate", { code: TLS_FAILED });
    const seen = createHash("sha256").update(chain[0]!).digest("hex");
    if (opts.kept !== undefined && opts.kept !== seen) {
      pending.length = 0;
      return fail("fingerprint", "the server's certificate changed", { code: CERTIFICATE_CHANGED }, {
        seen,
        kept: opts.kept,
      });
    }
    if (opts.kept === undefined) {
      try {
        opts.keep(seen);
      } catch (e) {
        return fail("fingerprint", `couldn't keep the fingerprint: ${(e as Error).message}`, { code: GENERAL }, { seen });
      }
    }

    const address = (way.stream as Partial<Socket>).remoteAddress ?? "";
    client!.send(encodeResponse({ x224: confirm, chain, serverAddress: address }));

    // Server to client, paused while the WebSocket's send buffer is full.
    const tls = up;
    tls.on("data", (d: Buffer) => {
      client!.send(d);
      if (client!.bufferedAmount > SEND_HIGH_WATER && !tls.isPaused()) {
        tls.pause();
        const check = setInterval(() => {
          if (finished || client!.bufferedAmount <= SEND_HIGH_WATER / 2) {
            clearInterval(check);
            tls.resume();
          }
        }, 20);
      }
    });
    tls.once("end", () => finish({ kind: "closed", by: "server" }));
    tls.once("close", () => finish({ kind: "closed", by: "server" }));
    passing = true;
    for (const p of pending.splice(0)) toServer(p);
  };

  // Client to server, the client paused while TLS's buffer is full.
  const toServer = (b: Buffer) => {
    if (up === undefined || finished) return;
    if (!up.write(b)) {
      client!.pause();
      up.once("drain", () => client?.resume());
    }
  };

  const session = (ws: WebSocket) => {
    client = ws;
    let first = true;
    firstTimer = setTimeout(() => fail("request", `no first message in ${seconds(waitMs)}`, undefined), waitMs);
    ws.on("message", (data: RawData) => {
      const b = buf(data);
      if (first) {
        first = false;
        clearTimeout(firstTimer);
        void begin(b);
      } else if (passing) toServer(b);
      else pending.push(b);
    });
    ws.on("error", () => {});
    ws.once("close", () => finish({ kind: "closed", by: "client" }));
  };

  http.on("connection", (s: Socket) => {
    if (raw !== undefined) {
      s.destroy();
      return;
    }
    raw = s;
    stopListening();
    s.on("error", () => {});
    s.setTimeout(waitMs, () => fail("request", `no first message in ${seconds(waitMs)}`, undefined));
    s.once("close", () => {
      if (client === undefined) finish({ kind: "failed", stage: "request", cause: "the client went before a WebSocket" });
    });
  });
  http.on("upgrade", (req: IncomingMessage, s: Socket, head: Buffer) => {
    if (s !== raw || client !== undefined || finished) {
      s.destroy();
      return;
    }
    s.setTimeout(0);
    wss.handleUpgrade(req, s, head, session);
  });
  http.on("request", (_req, res) => {
    res.writeHead(426, { connection: "close" });
    res.end();
    fail("request", "a request that is no WebSocket", undefined);
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => {
      http.off("error", reject);
      resolve();
    });
  });
  const port = (http.address() as AddressInfo).port;
  return { port, token, ended, close: () => finish({ kind: "closed", by: "client" }) };
}

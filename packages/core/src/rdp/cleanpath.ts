// RDCleanPath: the messages IronRDP's web client and a proxy exchange over the WebSocket before the bytes of RDP.
// One PDU is a DER SEQUENCE of EXPLICIT context fields, in this order, each optional but the version:
//   [0] version INTEGER (3390)          [1] error RDCleanPathErr      [2] destination UTF8String
//   [3] proxy auth UTF8String           [4] server auth UTF8String    [5] preconnection blob UTF8String
//   [6] X.224 OCTET STRING              [7] certificate chain SEQUENCE OF OCTET STRING
//   [9] server address UTF8String
// RDCleanPathErr is a SEQUENCE of [0] code, [1] HTTP status, [2] WSA error, [3] TLS alert (INTEGERs).
// The crate `ironrdp-rdcleanpath` decodes with der's derived decoder, which refuses a field it doesn't know and
// fields out of order; this decoder does the same, and never reads past the end of its buffer.

export const CLEANPATH_VERSION = 3390;

export interface CleanPathRequest {
  destination: string;
  proxyAuth: string;
  preconnectionBlob?: string;
  x224: Uint8Array;
}

export interface CleanPathResponse {
  x224: Uint8Array;
  chain: Uint8Array[];
  serverAddress: string;
}

export interface CleanPathErrorBody {
  code: number;
  httpStatus?: number;
  wsaLastError?: number;
  tlsAlert?: number;
}

export class CleanPathError extends Error {
  kind: "malformed" | "version";
  constructor(kind: "malformed" | "version", message: string) {
    super(message);
    this.name = "CleanPathError";
    this.kind = kind;
  }
}

const SEQUENCE = 0x30;
const INTEGER = 0x02;
const OCTETS = 0x04;
const UTF8 = 0x0c;
const KNOWN_FIELDS = new Set([0, 1, 2, 3, 4, 5, 6, 7, 9]);

function bad(what: string): never {
  throw new CleanPathError("malformed", `rdcleanpath: ${what}`);
}

// ---- encoding ----

function length(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function tlv(tag: number, body: Uint8Array): Uint8Array {
  return concat([Uint8Array.of(tag), length(body.length), body]);
}

function integer(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`rdcleanpath: ${n} is not a whole number from 0`);
  const bytes: number[] = [];
  do {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  } while (n > 0);
  if (bytes[0]! & 0x80) bytes.unshift(0);
  return tlv(INTEGER, Uint8Array.from(bytes));
}

const field = (n: number, inner: Uint8Array): Uint8Array => tlv(0xa0 | n, inner);
const utf8 = (s: string): Uint8Array => tlv(UTF8, new TextEncoder().encode(s));

function pdu(fields: Uint8Array[]): Uint8Array {
  return tlv(SEQUENCE, concat([field(0, integer(CLEANPATH_VERSION)), ...fields]));
}

export function encodeRequest(r: CleanPathRequest): Uint8Array {
  const fields = [field(2, utf8(r.destination)), field(3, utf8(r.proxyAuth))];
  if (r.preconnectionBlob !== undefined) fields.push(field(5, utf8(r.preconnectionBlob)));
  fields.push(field(6, tlv(OCTETS, r.x224)));
  return pdu(fields);
}

export function encodeResponse(r: CleanPathResponse): Uint8Array {
  return pdu([
    field(6, tlv(OCTETS, r.x224)),
    field(7, tlv(SEQUENCE, concat(r.chain.map((c) => tlv(OCTETS, c))))),
    field(9, utf8(r.serverAddress)),
  ]);
}

export function encodeError(e: CleanPathErrorBody): Uint8Array {
  const inner = [field(0, integer(e.code))];
  if (e.httpStatus !== undefined) inner.push(field(1, integer(e.httpStatus)));
  if (e.wsaLastError !== undefined) inner.push(field(2, integer(e.wsaLastError)));
  if (e.tlsAlert !== undefined) inner.push(field(3, integer(e.tlsAlert)));
  return pdu([field(1, tlv(SEQUENCE, concat(inner)))]);
}

// ---- decoding ----

interface Tlv {
  tag: number;
  body: Uint8Array;
  end: number; // the offset after this element in the buffer it was read from
}

function readTlv(buf: Uint8Array, at: number): Tlv {
  if (at + 2 > buf.length) bad("an element is cut short");
  const tag = buf[at]!;
  let len = buf[at + 1]!;
  let p = at + 2;
  if (len === 0x80) bad("an indefinite length is not DER");
  if (len & 0x80) {
    const k = len & 0x7f;
    if (k > 4) bad("a length of more than four bytes");
    if (p + k > buf.length) bad("a length is cut short");
    len = 0;
    for (let i = 0; i < k; i++) len = len * 256 + buf[p + i]!;
    p += k;
  }
  if (len > buf.length - p) bad("a length runs past the end");
  return { tag, body: buf.subarray(p, p + len), end: p + len };
}

// The one element a buffer holds, with nothing after it.
function only(buf: Uint8Array, tag: number, what: string): Uint8Array {
  const t = readTlv(buf, 0);
  if (t.tag !== tag) bad(`${what} has the wrong type`);
  if (t.end !== buf.length) bad(`bytes after ${what}`);
  return t.body;
}

function readInteger(buf: Uint8Array, what: string): number {
  const body = only(buf, INTEGER, what);
  if (body.length === 0 || body.length > 7) bad(`${what} is not a number hostx reads`);
  if (body[0]! & 0x80) bad(`${what} is negative`);
  let n = 0;
  for (const b of body) n = n * 256 + b;
  return n;
}

function readString(buf: Uint8Array, what: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(only(buf, UTF8, what));
  } catch (e) {
    if (e instanceof CleanPathError) throw e;
    return bad(`${what} is not UTF-8`);
  }
}

// The PDU's fields by number, the version checked first.
function fields(der: Uint8Array): Map<number, Uint8Array> {
  const seq = only(der, SEQUENCE, "the message");
  const out = new Map<number, Uint8Array>();
  let at = 0;
  let last = -1;
  while (at < seq.length) {
    const f = readTlv(seq, at);
    at = f.end;
    if ((f.tag & 0xe0) !== 0xa0) bad("a field is not a context field");
    const n = f.tag & 0x1f;
    if (!KNOWN_FIELDS.has(n)) bad(`an unknown field [${n}]`);
    if (n <= last) bad(`field [${n}] is out of order`);
    last = n;
    out.set(n, f.body);
  }
  const version = out.get(0);
  if (version === undefined) bad("no version");
  const v = readInteger(version, "the version");
  if (v !== CLEANPATH_VERSION) {
    throw new CleanPathError("version", `rdcleanpath: version ${v}, not ${CLEANPATH_VERSION}`);
  }
  return out;
}

function readOctets(buf: Uint8Array, what: string): Uint8Array {
  return only(buf, OCTETS, what);
}

export function decodeRequest(der: Uint8Array): CleanPathRequest {
  const f = fields(der);
  if (f.has(1) || f.has(7) || f.has(9)) bad("a request holds a field of a response");
  const destination = f.get(2);
  const proxyAuth = f.get(3);
  const x224 = f.get(6);
  if (destination === undefined) bad("a request without a destination");
  if (proxyAuth === undefined) bad("a request without a proxy auth");
  if (x224 === undefined) bad("a request without an X.224 request (a VMConnect request, which hostx doesn't take)");
  const r: CleanPathRequest = {
    destination: readString(destination, "the destination"),
    proxyAuth: readString(proxyAuth, "the proxy auth"),
    x224: readOctets(x224, "the X.224 request"),
  };
  const pcb = f.get(5);
  if (pcb !== undefined) r.preconnectionBlob = readString(pcb, "the preconnection blob");
  if (f.has(4)) readString(f.get(4)!, "the server auth");
  return r;
}

export function decodeResponse(der: Uint8Array): CleanPathResponse {
  const f = fields(der);
  if (f.has(1)) bad("an error, not a response");
  const x224 = f.get(6);
  const chain = f.get(7);
  const addr = f.get(9);
  if (x224 === undefined || chain === undefined || addr === undefined) bad("a response without its X.224, chain or address");
  const list = only(chain, SEQUENCE, "the chain");
  const certs: Uint8Array[] = [];
  for (let at = 0; at < list.length; ) {
    const c = readTlv(list, at);
    if (c.tag !== OCTETS) bad("a certificate has the wrong type");
    certs.push(c.body);
    at = c.end;
  }
  return { x224: readOctets(x224, "the X.224 answer"), chain: certs, serverAddress: readString(addr, "the server address") };
}

export function decodeError(der: Uint8Array): CleanPathErrorBody {
  const f = fields(der);
  const err = f.get(1);
  if (err === undefined) bad("a response, not an error");
  const seq = only(err, SEQUENCE, "the error");
  const out: Partial<CleanPathErrorBody> = {};
  const names = ["code", "httpStatus", "wsaLastError", "tlsAlert"] as const;
  let last = -1;
  for (let at = 0; at < seq.length; ) {
    const t = readTlv(seq, at);
    at = t.end;
    const n = t.tag & 0x1f;
    if ((t.tag & 0xe0) !== 0xa0 || n > 3) bad("an unknown field in the error");
    if (n <= last) bad("the error's fields are out of order");
    last = n;
    out[names[n]!] = readInteger(t.body, `the error's ${names[n]}`);
  }
  if (out.code === undefined) bad("an error without a code");
  return out as CleanPathErrorBody;
}

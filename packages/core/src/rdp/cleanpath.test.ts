import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLEANPATH_VERSION,
  CleanPathError,
  decodeError,
  decodeRequest,
  decodeResponse,
  encodeError,
  encodeRequest,
  encodeResponse,
} from "./cleanpath.ts";

// The tests run from src/ or from the compiled copy in .build/: the fixtures are found by walking up.
function vectors(): Record<string, Uint8Array> {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, "packages", "core", "test", "fixtures", "rdcleanpath", "vectors.json");
    if (existsSync(candidate)) {
      const raw = JSON.parse(readFileSync(candidate, "utf8")) as Record<string, string>;
      return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Buffer.from(v, "hex")]));
    }
    const up = dirname(dir);
    if (up === dir) throw new Error("the rdcleanpath vectors weren't found");
    dir = up;
  }
}

const V = vectors();
const DEADBEFF = Uint8Array.from([0xde, 0xad, 0xbe, 0xff]);

function malformed(f: () => unknown): void {
  assert.throws(f, (e: unknown) => e instanceof CleanPathError && e.kind === "malformed");
}

test("decodes_every_request_vector", () => {
  assert.equal(CLEANPATH_VERSION, 3390);
  const r = decodeRequest(V.REQUEST_DER!);
  assert.equal(r.destination, "destination");
  assert.equal(r.proxyAuth, "proxy auth");
  assert.equal(r.preconnectionBlob, "PCB");
  assert.deepEqual(new Uint8Array(r.x224), DEADBEFF);
  // A VMConnect request carries no X.224: hostx has no use for it and says so.
  assert.throws(
    () => decodeRequest(V.VMCONNECT_REQUEST_DER!),
    (e: unknown) => e instanceof CleanPathError && e.kind === "malformed" && /X\.224/.test(e.message),
  );
});

test("encodes_every_response_vector_byte_for_byte", () => {
  // The vector's server address is a private one of IronRDP's test: read from it, not written here (the scan).
  const back = decodeResponse(V.RESPONSE_SUCCESS_DER!);
  assert.deepEqual(new Uint8Array(back.x224), DEADBEFF);
  assert.deepEqual(back.chain.map((c) => Buffer.from(c).toString("hex")), ["deadbeff", "deadbeff", "deadbeff"]);
  assert.match(back.serverAddress, /^[0-9.]+$/);
  const ok = encodeResponse({ x224: DEADBEFF, chain: [DEADBEFF, DEADBEFF, DEADBEFF], serverAddress: back.serverAddress });
  assert.deepEqual(Buffer.from(ok).toString("hex"), Buffer.from(V.RESPONSE_SUCCESS_DER!).toString("hex"));
  // The request the test clients send is the crate's too.
  const req = encodeRequest({ destination: "destination", proxyAuth: "proxy auth", preconnectionBlob: "PCB", x224: DEADBEFF });
  assert.deepEqual(Buffer.from(req).toString("hex"), Buffer.from(V.REQUEST_DER!).toString("hex"));
});

test("error_vectors_round_trip", () => {
  const http = encodeError({ code: 1, httpStatus: 500 });
  assert.deepEqual(Buffer.from(http).toString("hex"), Buffer.from(V.RESPONSE_HTTP_ERROR_DER!).toString("hex"));
  assert.deepEqual(decodeError(V.RESPONSE_HTTP_ERROR_DER!), { code: 1, httpStatus: 500 });
  const tls = encodeError({ code: 1, tlsAlert: 48 });
  assert.deepEqual(Buffer.from(tls).toString("hex"), Buffer.from(V.RESPONSE_TLS_ERROR_DER!).toString("hex"));
  assert.deepEqual(decodeError(V.RESPONSE_TLS_ERROR_DER!), { code: 1, tlsAlert: 48 });
  // A code above 127 needs a leading zero byte in DER; one above 255 two bytes.
  assert.deepEqual(decodeError(encodeError({ code: 16384 })), { code: 16384 });
  assert.deepEqual(decodeError(encodeError({ code: 200, httpStatus: 401 })), { code: 200, httpStatus: 401 });
  // An error is no response, and a response no error.
  malformed(() => decodeResponse(V.RESPONSE_HTTP_ERROR_DER!));
  malformed(() => decodeError(V.RESPONSE_SUCCESS_DER!));
});

test("a_truncated_request_is_malformed", () => {
  const full = V.REQUEST_DER!;
  for (let n = 0; n < full.length; n++) malformed(() => decodeRequest(full.subarray(0, n)));
  // Trailing bytes after the sequence are no request either.
  malformed(() => decodeRequest(Buffer.concat([full, Buffer.from([0])])));
  // Nor is a sequence of something else.
  malformed(() => decodeRequest(Buffer.from([0x04, 0x01, 0x00])));
});

test("a_length_over_the_buffer_is_malformed", () => {
  const full = Buffer.from(V.REQUEST_DER!);
  // The outer length says more than there is.
  const outer = Buffer.from(full);
  outer[1] = 0x7f;
  malformed(() => decodeRequest(outer));
  // An inner length (the destination's string) says more than its field holds.
  const inner = Buffer.from(full);
  const at = inner.indexOf(Buffer.from("0c0b", "hex"));
  inner[at + 1] = 0x40;
  malformed(() => decodeRequest(inner));
  // A long-form length of eight bytes, and the indefinite form.
  malformed(() => decodeRequest(Buffer.from([0x30, 0x88, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])));
  malformed(() => decodeRequest(Buffer.from([0x30, 0x80, 0x00, 0x00])));
});

test("another_version_is_refused", () => {
  const other = Buffer.from(V.REQUEST_DER!);
  // version 3390 is 0x0d3e: make it 3391.
  const at = other.indexOf(Buffer.from("0d3e", "hex"));
  other[at + 1] = 0x3f;
  assert.throws(
    () => decodeRequest(other),
    (e: unknown) => e instanceof CleanPathError && e.kind === "version" && /3391/.test(e.message),
  );
});

test("a_field_out_of_order_or_unknown_is_malformed", () => {
  // The destination [2] before the version [0].
  const dest = Buffer.from("a20d0c0b64657374696e6174696f6e", "hex");
  const version = Buffer.from("a00402020d3e", "hex");
  const swapped = Buffer.concat([dest, version]);
  malformed(() => decodeRequest(Buffer.concat([Buffer.from([0x30, swapped.length]), swapped])));
  // An unknown field [8] after the X.224.
  const full = Buffer.from(V.REQUEST_DER!);
  const extra = Buffer.from("a8030c0161", "hex");
  const body = Buffer.concat([full.subarray(2), extra]);
  malformed(() => decodeRequest(Buffer.concat([Buffer.from([0x30, body.length]), body])));
  // A destination that is no UTF-8.
  const bad = Buffer.from(full);
  bad[bad.indexOf(Buffer.from("destination"))] = 0xff;
  malformed(() => decodeRequest(bad));
});

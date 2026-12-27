import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

// For the tests only: a self-signed certificate (P-256, ECDSA with SHA-256, X.509 v3 with no extensions) made in
// the test, as a Windows host's own is, so the fake RDP server needs no file and no openssl.

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const b: number[] = [];
  while (n > 0) {
    b.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (tag: number, body: Buffer): Buffer => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...parts: Buffer[]): Buffer => tlv(0x30, Buffer.concat(parts));
const oid = (hex: string): Buffer => tlv(0x06, Buffer.from(hex, "hex"));
const ECDSA_SHA256 = "2a8648ce3d040302"; // 1.2.840.10045.4.3.2
const COMMON_NAME = "550403"; // the OID of commonName

function name(cn: string): Buffer {
  return seq(tlv(0x31, seq(oid(COMMON_NAME), tlv(0x0c, Buffer.from(cn)))));
}

export interface TestCert {
  der: Buffer;
  certPem: string;
  keyPem: string;
  sha256: string;
}

export function selfSigned(cn = "test.example.test"): TestCert {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const serial = randomBytes(8);
  serial[0] = (serial[0]! & 0x7f) | 0x01; // positive, and no leading zero byte (DER's INTEGER is minimal)
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    seq(oid(ECDSA_SHA256)),
    name(cn),
    seq(tlv(0x17, Buffer.from("260101000000Z")), tlv(0x17, Buffer.from("491231235959Z"))),
    name(cn),
    publicKey.export({ type: "spki", format: "der" }),
  );
  const sig = sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" });
  const der = seq(tbs, seq(oid(ECDSA_SHA256)), tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const b64 = der.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd();
  return {
    der,
    certPem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    keyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    sha256: createHash("sha256").update(der).digest("hex"),
  };
}

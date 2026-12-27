import { test } from "node:test";
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { selfSigned } from "./testcert.ts";

// A serial with a needless leading zero is DER that OpenSSL refuses ("illegal padding"): about one in 512 before.
test("every_test_certificate_parses", () => {
  for (let i = 0; i < 3000; i++) {
    const c = selfSigned();
    assert.doesNotThrow(() => new X509Certificate(c.der), `certificate ${i}`);
  }
});

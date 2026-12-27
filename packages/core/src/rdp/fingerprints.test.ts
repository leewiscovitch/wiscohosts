import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepFingerprint, keptFingerprint } from "./fingerprints.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);

function dir(): string {
  return mkdtempSync(join(tmpdir(), "hostx-fp-"));
}

test("no_file_means_nothing_kept", () => {
  const d = dir();
  try {
    assert.equal(keptFingerprint(d, "web-1"), undefined);
  } finally {
    rmSync(d, { recursive: true });
  }
});

test("a_kept_fingerprint_is_read_back_and_replaced", () => {
  const d = dir();
  try {
    keepFingerprint(d, "web-1", A);
    keepFingerprint(d, "web-2", B);
    assert.equal(keptFingerprint(d, "web-1"), A);
    keepFingerprint(d, "web-1", B);
    assert.equal(keptFingerprint(d, "web-1"), B);
    assert.equal(keptFingerprint(d, "web-2"), B);
    assert.equal(keptFingerprint(d, "web-3"), undefined);
    assert.equal(readFileSync(join(d, "known_desktops"), "utf8"), `web-2 sha256:${B}\nweb-1 sha256:${B}\n`);
  } finally {
    rmSync(d, { recursive: true });
  }
});

test("a_bad_line_stops_with_file_and_line", () => {
  const d = dir();
  try {
    writeFileSync(join(d, "known_desktops"), `web-1 sha256:${A}\nweb-2 md5:abc\n`);
    assert.throws(() => keptFingerprint(d, "web-1"), /known_desktops: line 2: /);
    // Blank lines and comments are allowed.
    writeFileSync(join(d, "known_desktops"), `# kept by hostx\n\nweb-1 sha256:${A}\n`);
    assert.equal(keptFingerprint(d, "web-1"), A);
  } finally {
    rmSync(d, { recursive: true });
  }
});

test("a_bad_name_or_fingerprint_is_not_kept", () => {
  const d = dir();
  try {
    assert.throws(() => keepFingerprint(d, "web 1", A));
    assert.throws(() => keepFingerprint(d, "web-1", "abc"));
  } finally {
    rmSync(d, { recursive: true });
  }
});

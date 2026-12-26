import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan, builtInPatterns, loadPrivatePatterns } from "./scan.ts";

function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "scan-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

test("scan_finds_an_address", () => {
  const root = folder({ "a.txt": "ok\nhost 10.1.2.3 here\n" }); // scan:ok
  const hits = scan(root, builtInPatterns);
  assert.deepEqual(hits, [{ file: "a.txt", line: 2, match: "10.1.2.3" }]); // scan:ok
});

test("scan_allows_the_examples", () => {
  const root = folder({
    "a.txt": "127.0.0.1 0.0.0.0 i-0123456789abcdef0\nnothing 123\n",
  });
  assert.deepEqual(scan(root, builtInPatterns), []);
});

test("scan_finds_an_instance_id_and_an_account_number", () => {
  const root = folder({ "a.txt": "i-0abc1234def56789a\n123456789012\n" }); // scan:ok
  assert.equal(scan(root, builtInPatterns).length, 2);
});

test("scan_reads_private_patterns", () => {
  const root = folder({ "a.txt": "a secret-word here\n", "p": "# c\n\nsecret-word\n" });
  const patterns = loadPrivatePatterns(join(root, "p"));
  assert.equal(patterns.length, 1);
  const hits = scan(root, patterns);
  assert.equal(hits.length, 2); // a.txt and the patterns file itself are both in this folder
  assert.equal(hits.some((h) => h.file === "a.txt" && h.line === 1), true);
});

test("scan_missing_private_patterns_is_not_an_error", () => {
  assert.deepEqual(loadPrivatePatterns(join(tmpdir(), "no-such-file-hostx")), []);
});

test("scan_skips_node_modules_and_git", () => {
  const root = folder({
    "node_modules/x/a.txt": "10.1.2.3\n", // scan:ok
    ".git/config": "10.1.2.3\n", // scan:ok
    "packages/x/.vscode-test/vscode/a.js": "10.1.2.3\n", // scan:ok
  });
  assert.deepEqual(scan(root, builtInPatterns), []);
});

test("scan_skips_marked_lines", () => {
  const root = folder({ "a.txt": "10.1.2.3 scan:ok\n" }); // scan:ok
  assert.deepEqual(scan(root, builtInPatterns), []);
});

test("scan_ignores_the_repository_name", () => {
  const root = folder({ "a.txt": "wiscohosts\n", "b.json": '"publisher": "leewiscovitch"\n' }); // scan:ok
  assert.deepEqual(scan(root, [/wisco/i]), []); // scan:ok
  const other = folder({ "a.txt": "wiscoother\n" }); // scan:ok
  assert.equal(scan(other, [/wisco/i]).length, 1); // scan:ok
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { listErrors, sentence } from "./messages.ts";

test("sentence_has_no_errno_and_no_function_name", () => {
  const e = Object.assign(new Error("spawn ssh ENOENT"), { code: "ENOENT", errno: -2 });
  e.stack = "Error: spawn ssh ENOENT\n    at ChildProcess._handle.onexit (node:internal/child_process:285:19)\n    at openTerminal (/x/y.js:1:1)";
  const s = sentence("terminal", "web-1", e);
  assert.doesNotMatch(s, /ENOENT|errno|openTerminal|at \S+ \(/);
  assert.match(s, /^The terminal on web-1 didn't open: .+\.$/);
});

test("list_error_sentence", () => {
  assert.equal(listErrors(1), 'The list has 1 error. Open "Hosts: check the list" to see them.');
  assert.match(listErrors(3), /3 errors/);
});

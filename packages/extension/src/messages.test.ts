import { test } from "node:test";
import assert from "node:assert/strict";
import { certificateChanged, desktopSentence, listErrors, noDesktop, sentence, wrongPassword } from "./messages.ts";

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

test("desktop_sentences_are_the_plans", () => {
  assert.equal(wrongPassword("web-1", "admin"), "The sign-in to web-1 as admin was refused: the password is wrong or has run out.");
  const c = certificateChanged("web-1", "a".repeat(64), "b".repeat(64));
  assert.match(c, /^The desktop on web-1 didn't open: its certificate isn't the one kept for it\./);
  assert.ok(c.includes(`sha256:${"a".repeat(64)}`) && c.includes(`sha256:${"b".repeat(64)}`));
  assert.equal(noDesktop("web-1"), 'The desktop on web-1 didn\'t open: it has no "rdp" table in the list. Add one with "Hosts: edit the list".');
  assert.equal(desktopSentence("web-1", "failed", { cause: "this host wants Kerberos", next: "Open it in the native client." }), "The desktop on web-1 didn't open: this host wants Kerberos. Open it in the native client.");
  assert.equal(desktopSentence("web-1", "ended", { cause: "web-1 ended the desktop", next: "Connect again from the tab." }), "The desktop on web-1 ended: web-1 ended the desktop. Connect again from the tab.");
});

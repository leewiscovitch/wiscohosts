import { test } from "node:test";
import assert from "node:assert/strict";
import { desktopCause } from "./causes.ts";

// The component's error texts as the page reported them against a Windows 11 guest (plan 0.3 T4; the page's
// `detail`, whole): WRONG (a wrong password, and also an unknown user), CHANGED, UNREACHABLE, ENDED_BY_USER. The
// locked, disabled and expired texts are the recorded one's shape with the status the server sends for each
// (MS-ERREF's NTSTATUS names): no account was locked on purpose. KERBEROS is a stand-in until a domain's host is
// tried (plan T6): only the word is relied on.
const WRONG = "LogonFailure: [CredSSP] CredSSP: InvalidToken: CredSSP server returned an error status; status is STATUS_LOGON_FAILURE [0xc000006d]";
const LOCKED = "LogonFailure: [CredSSP] CredSSP: InvalidToken: CredSSP server returned an error status; status is STATUS_ACCOUNT_LOCKED_OUT [0xc0000234]";
const DISABLED = "LogonFailure: [CredSSP] CredSSP: InvalidToken: CredSSP server returned an error status; status is STATUS_ACCOUNT_DISABLED [0xc0000072]";
const EXPIRED = "LogonFailure: [CredSSP] CredSSP: InvalidToken: CredSSP server returned an error status; status is STATUS_PASSWORD_EXPIRED [0xc0000071]";
const CHANGED = "RDCleanPath [error 16384]: received an RDCleanPath error: implementation-specific error (code 16384)";
const UNREACHABLE = "RDCleanPath [error 103]: received an RDCleanPath error: target unreachable (code 103)";
const KERBEROS = "NegotiationFailure: [CredSSP] CredSSP: the server wants Kerberos: no KDC proxy was given";
const ENDED_BY_USER = "user initiated disconnect";

test("sign_in_causes_have_sentences", () => {
  const wrong = desktopCause({ detail: WRONG }, "web-1");
  assert.equal(wrong.kind, "password");
  assert.equal(wrong.cause, "the password is wrong or has run out");
  assert.equal(desktopCause({ detail: EXPIRED }, "web-1").kind, "password");
  const locked = desktopCause({ detail: LOCKED }, "web-1");
  assert.equal(locked.cause, "the account is locked");
  assert.match(locked.next ?? "", /unlock/);
  assert.equal(desktopCause({ detail: DISABLED }, "web-1").cause, "the account is disabled");
  const k = desktopCause({ detail: KERBEROS }, "web-1");
  assert.equal(k.cause, "this host wants Kerberos");
  assert.equal(k.next, "Open it in the native client.");
  assert.equal(k.kind, "kerberos");
});

test("the_proxys_end_says_more_than_the_pages_code", () => {
  const c = desktopCause({ kind: "failed", stage: "fingerprint", cause: "the server's certificate changed", seen: "b".repeat(64), kept: "a".repeat(64) }, "web-1");
  assert.equal(c.kind, "certificate");
  assert.equal(c.cause, "the host's certificate isn't the one kept for it");
  // the page's own code alone, when the proxy's end isn't known
  assert.equal(desktopCause({ detail: CHANGED }, "web-1").kind, "certificate");
  assert.equal(desktopCause({ detail: UNREACHABLE }, "web-1").cause, "the host couldn't be reached");
});

test("the_way_in_reuses_the_files_causes", () => {
  const never = desktopCause({ kind: "failed", stage: "way-in", cause: "the relay's command exited 255" }, "web-1", "Host key verification failed.\n");
  assert.equal(never.cause, "this laptop has never met the host");
  assert.equal(never.next, "Open a terminal on web-1 once and answer ssh's question, then try again.");
  const aws = desktopCause({ kind: "failed", stage: "way-in", cause: "aws ended first" }, "db-1", "An error occurred (TargetNotConnected) when calling the StartSession operation\n");
  assert.equal(aws.cause, "AWS's session to the host didn't start");
  const refused = desktopCause({ kind: "failed", stage: "way-in", cause: "reach 127.0.0.1:1: ECONNREFUSED" }, "web-1");
  assert.equal(refused.cause, "nothing answered on the host's desktop port");
  const x224 = desktopCause({ kind: "failed", stage: "x224", cause: "no answer from the server in 20 s" }, "web-1");
  assert.equal(x224.cause, "the host didn't answer as a remote desktop");
});

test("an_end_by_the_server_and_by_the_person", () => {
  assert.equal(desktopCause({ detail: ENDED_BY_USER }, "web-1").kind, "disconnected");
  const server = desktopCause({ kind: "closed", by: "server" }, "web-1");
  assert.equal(server.cause, "web-1 ended the desktop");
  assert.equal(server.kind, "ended");
  assert.equal(desktopCause({ detail: "server-side disconnect: logoff by another user" }, "web-1").kind, "ended");
  // recorded: the rig took the same session over while the tab had it
  const taken = desktopCause({ detail: "[Protocol independent error] Another user connected to the server, forcing the disconnection of the current connection" }, "web-1");
  assert.equal(taken.cause, "another connection took the desktop over");
  assert.equal(taken.kind, "ended");
});

test("an_unknown_text_is_quoted_short_and_holds_no_backtrace", () => {
  const long = `General: ${"x".repeat(300)}\n    at frame (page.js:1:2)`;
  const c = desktopCause({ detail: long }, "web-1");
  assert.ok(c.cause.length < 130, c.cause);
  assert.doesNotMatch(c.cause, /page\.js|\n/);
});

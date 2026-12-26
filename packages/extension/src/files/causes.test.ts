import { test } from "node:test";
import assert from "node:assert/strict";
import { SftpError } from "../../../core/src/index.ts";
import { causeOf } from "./causes.ts";
import { HostGone } from "./uri.ts";

const lost = (detail?: string) => new SftpError("connection-lost", "sftp: start: the connection ended", undefined, detail);

test("unknown_host_key_says_open_a_terminal", () => {
  const c = causeOf(lost("Host key verification failed."), "No ED25519 host key is known for web-1.example and you have requested strict checking.\nHost key verification failed.\n", "web-1");
  assert.equal(c.cause, "this laptop has never met the host");
  assert.equal(c.next, "Open a terminal on web-1 once and answer ssh's question, then try again.");
});

test("agent_refusal_says_answer_the_prompt", () => {
  for (const stderr of ["sign_and_send_pubkey: signing failed for ED25519 \"k\" from agent: agent refused operation\nu@web-1.example: Permission denied (publickey).\n", "u@web-1.example: Permission denied (publickey,password).\n"]) {
    const c = causeOf(lost(), stderr, "web-1");
    assert.equal(c.cause, "the SSH key wasn't offered or wasn't taken");
    assert.equal(c.next, "Answer your key agent's prompt, or open a terminal on web-1 to see what ssh says.");
  }
});

test("a_lost_connection_says_so", () => {
  assert.equal(causeOf(lost(), "", "web-1").cause, "the connection to the host was lost");
  assert.equal(causeOf(new SftpError("timeout", "sftp: read /a: no answer in 60 s"), "", "web-1").cause, "the host didn't answer in time");
});

test("a_cause_never_holds_stderr_whole", () => {
  const stderr = Array.from({ length: 39 }, (_, i) => `debug1: line ${i} of ssh's chatter`).join("\n") + "\nssh: connect to host web-1.example port 22: Connection refused\n";
  const c = causeOf(lost(), stderr, "web-1");
  assert.equal(c.cause.includes("\n"), false);
  assert.ok(c.cause.length < 120, c.cause);
  assert.doesNotMatch(c.cause, /debug1/);
  assert.equal(c.cause, "nothing answered on the host's SSH port");
  const odd = causeOf(lost(), stderr.replace("Connection refused", "something new and odd."), "web-1");
  assert.equal(odd.cause, "ssh said \"connect to host web-1.example port 22: something new and odd\"");
});

test("a_host_gone_names_the_list", () => {
  const c = causeOf(new HostGone("web-9"), "", "web-9");
  assert.equal(c.cause, "web-9 isn't in the list now");
  assert.ok(c.next);
});

test("the_servers_own_refusals_are_plain", () => {
  assert.equal(causeOf(new SftpError("permission-denied", "sftp: write /etc/x: Permission denied", "/etc/x"), "", "web-1").cause, "the host refused it: no permission");
  assert.equal(causeOf(new SftpError("no-such-file", "sftp: stat /x: No such file", "/x"), "", "web-1").cause, "/x isn't there");
  assert.equal(causeOf(new SftpError("failure", "sftp: remove the folder /d: Failure", "/d"), "", "web-1").cause, "the host said \"Failure\"");
});

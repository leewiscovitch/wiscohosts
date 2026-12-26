import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { terminalLaunch } from "./terminal.ts";

// A list in a folder of its own, with no ~/.ssh/config; aws "answers" with the given code.
function site(toml: string, awsCode = 0) {
  const dir = mkdtempSync(join(tmpdir(), "hostx-term-"));
  writeFileSync(join(dir, "hosts.toml"), toml);
  const env = { HOSTX_CONFIG_DIR: dir, HOME: dir, USERPROFILE: dir, PATH: "/bin", ELECTRON_RUN_AS_NODE: "1" };
  const probe = async () => awsCode;
  return { env, probe, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const WEB = `[host.web-1]\nvia = "direct"\naddress = "web-1.example.test"\nssh_user = "admin"\nssh_port = 2222\n`;
const APP = `[host.app-1]\nvia = "ssm"\ninstance = "i-0123456789abcdef0"\naws_profile = "example"\naws_region = "eu-example-1"\n`;

test("terminal_runs_the_system_ssh_itself", async () => {
  const s = site(WEB);
  try {
    const r = await terminalLaunch("web-1", "ssh", { env: s.env, platform: "linux", probe: s.probe });
    assert.ok("shellPath" in r, JSON.stringify(r));
    assert.equal(r.shellPath, "ssh");
    assert.ok(r.shellArgs.includes("2222"));
    assert.equal(r.shellArgs.at(-1), "admin@web-1.example.test");
    assert.equal(r.name, "web-1");
  } finally {
    s.done();
  }
});

test("terminal_env_has_no_run_as_node", async () => {
  const s = site(WEB);
  try {
    const r = await terminalLaunch("web-1", "ssh", { env: s.env, platform: "linux", probe: s.probe });
    assert.ok("env" in r);
    assert.equal("ELECTRON_RUN_AS_NODE" in r.env, false);
    assert.equal(r.env.PATH, "/bin");
  } finally {
    s.done();
  }
});

test("terminal_for_an_unknown_host_says_so", async () => {
  const s = site(WEB);
  try {
    const r = await terminalLaunch("web-2", "ssh", { env: s.env, platform: "linux", probe: s.probe });
    assert.ok("message" in r);
    assert.match(r.message, /web-2/);
    assert.match(r.message, /web-1/); // the near name
  } finally {
    s.done();
  }
});

test("terminal_with_list_errors_names_the_check", async () => {
  const s = site(`[host.x]\nvia = "nowhere"\n`);
  try {
    const r = await terminalLaunch("x", "ssh", { env: s.env, platform: "linux", probe: s.probe });
    assert.ok("message" in r);
    assert.match(r.message, /hostx check/);
  } finally {
    s.done();
  }
});

test("ssm_shell_runs_aws_itself", async () => {
  const s = site(APP);
  try {
    const r = await terminalLaunch("app-1", "shell", { env: s.env, platform: "linux", probe: s.probe });
    assert.ok("shellPath" in r, JSON.stringify(r));
    assert.equal(r.shellPath, "aws");
    assert.ok(r.shellArgs.includes("i-0123456789abcdef0"));
  } finally {
    s.done();
  }
});

test("ssm_host_without_aws_says_so", async () => {
  const s = site(APP, 127);
  try {
    const r = await terminalLaunch("app-1", "ssh", { env: s.env, platform: "linux", probe: s.probe });
    assert.ok("message" in r);
    assert.match(r.message, /AWS CLI/);
  } finally {
    s.done();
  }
});

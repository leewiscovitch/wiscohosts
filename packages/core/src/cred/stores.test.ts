import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Exec, ExecResult } from "./exec.ts";
import { storeFor } from "./index.ts";
import { passwordLine } from "./macos.ts";
import type { SecretStore } from "./store.ts";

// Each store against a fake of its tool that keeps entries in a Map, reading the request the way the tool would
// (secret-tool's stdin, `security -i`'s line, the PowerShell script's base64 JSON). Every argv is recorded.

const SECRET = "pa ss'\"\\wörd $(x) `y`"; // blanks, quotes, a backslash, non-ASCII, shell characters

function ok(stdout = ""): ExecResult {
  return { code: 0, stdout, stderr: "" };
}

function fakeTool(platform: NodeJS.Platform): { exec: Exec; argvs: string[][]; entries: Map<string, string> } {
  const entries = new Map<string, string>();
  const argvs: string[][] = [];
  const exec: Exec = async (argv, options = {}) => {
    argvs.push(argv);
    const input = options.input ?? "";
    if (platform === "linux") {
      const [, verb] = argv;
      const key = argv.at(-1)!;
      if (verb === "lookup") return entries.has(key) ? ok(entries.get(key)) : { code: 1, stdout: "", stderr: "" };
      if (verb === "store") return entries.set(key, input), ok();
      if (verb === "clear") return entries.delete(key), ok();
    }
    if (platform === "darwin") {
      const s = argv[argv.indexOf("-s") + 1]!;
      if (argv[1] === "default-keychain") return ok('    "/Users/x/Library/Keychains/login.keychain-db"\n');
      if (argv[1] === "find-generic-password") {
        if (!entries.has(s)) return { code: 44, stdout: "", stderr: "" };
        const v = entries.get(s)!;
        const bytes = Buffer.from(v, "utf8");
        const printable = bytes.every((b) => b >= 0x20 && b <= 0x7e);
        const said = printable ? `"${v}"` : `0x${bytes.toString("hex").toUpperCase()}  "escaped"`;
        return { code: 0, stdout: 'keychain: "x"\n', stderr: `password: ${said}\n` };
      }
      if (argv[1] === "delete-generic-password") return entries.delete(s) ? ok() : { code: 44, stdout: "", stderr: "" };
      if (argv[1] === "-i") {
        const words = input.trim().split(" ");
        assert.equal(words[0], "add-generic-password");
        const service = words[words.indexOf("-s") + 1]!;
        entries.set(service, Buffer.from(words[words.indexOf("-X") + 1]!, "hex").toString("utf8"));
        return ok();
      }
    }
    if (platform === "win32") {
      assert.equal(argv[0], "powershell.exe");
      const req = JSON.parse(Buffer.from(input.trim(), "base64").toString("utf8")) as { op: string; target: string; secret?: string };
      const has = entries.has(req.target);
      if (req.op === "probe") return ok();
      if (req.op === "get") return has ? ok(Buffer.from(entries.get(req.target)!, "utf8").toString("base64")) : { code: 3, stdout: "", stderr: "" };
      if (req.op === "set") return entries.set(req.target, req.secret!), ok();
      if (req.op === "remove") return entries.delete(req.target) ? ok() : { code: 3, stdout: "", stderr: "" };
    }
    throw new Error(`the fake has no answer for ${argv.join(" ")}`);
  };
  return { exec, argvs, entries };
}

async function roundTrip(store: SecretStore, name: string, secret: string): Promise<void> {
  assert.equal(await store.get(name), undefined);
  await store.set(name, secret);
  assert.equal(await store.get(name), secret);
  await store.set(name, `${secret}2`); // replaces
  assert.equal(await store.get(name), `${secret}2`);
  assert.equal(await store.remove(name), true);
  assert.equal(await store.get(name), undefined);
  assert.equal(await store.remove(name), false);
}

for (const platform of ["linux", "darwin", "win32"] as const) {
  test(`secret_is_never_in_argv (${platform})`, async () => {
    const tool = fakeTool(platform);
    const store = storeFor(platform, tool.exec);
    assert.equal(await store.available(), true);
    await roundTrip(store, "domain-admin", SECRET);
    await roundTrip(store, "domain-admin", "plain-ascii 1");
    assert.ok(tool.argvs.length >= 8);
    const hex = Buffer.from(SECRET, "utf8").toString("hex");
    for (const argv of tool.argvs) {
      for (const word of argv) {
        assert.ok(!word.includes(SECRET) && !word.includes("pa ss") && !word.includes(hex), `a secret in ${argv.join(" ")}`);
      }
    }
    // The entry's name in every store.
    assert.deepEqual([...tool.entries.keys()], []);
    await store.set("db-local", "x");
    assert.deepEqual([...tool.entries.keys()], ["hostx:db-local"]);
  });
}

test("windows_no_logon_session_is_not_available", async () => {
  const exec: Exec = async () => ({ code: 4, stdout: "", stderr: "" });
  const store = storeFor("win32", exec);
  assert.equal(await store.available(), false);
  await assert.rejects(store.get("x"), /read the password of 'x': this logon has no credentials/);
});

test("linux_without_a_bus_is_not_available", async () => {
  const noBus: Exec = async () => ({ code: 1, stdout: "", stderr: "Cannot autolaunch D-Bus without X11 $DISPLAY" });
  assert.equal(await storeFor("linux", noBus).available(), false);
  const missing: Exec = async () => {
    throw Object.assign(new Error("spawn secret-tool ENOENT"), { code: "ENOENT" });
  };
  assert.equal(await storeFor("linux", missing).available(), false);
  assert.equal(await storeFor("darwin", missing).available(), false);
  assert.equal(await storeFor("win32", missing).available(), false);
});

test("macos_password_line_forms", () => {
  assert.equal(passwordLine('password: "a "quoted" one"\n', "x"), 'a "quoted" one');
  assert.equal(passwordLine("password: 0x77C3B6  \"w\\303\\266\"\n", "x"), "wö");
  assert.equal(passwordLine("password: \n", "x"), "");
  assert.equal(passwordLine('password: "deadbeef"\n', "x"), "deadbeef");
  assert.throws(() => passwordLine("nothing\n", "x"), /no password line/);
});

test("macos_set_failure_is_an_error", async () => {
  // `security -i` exits 0 even when its command failed; the error is on stderr.
  const exec: Exec = async () => ({ code: 0, stdout: "", stderr: "security: SecKeychainItemCreateFromContent: User interaction is not allowed." });
  await assert.rejects(storeFor("darwin", exec).set("x", "y"), /store the password of 'x': security: .*not allowed/);
});

// The machine's own store, where it answers: CI's Windows and macOS runners, a Linux desktop or a CI job with a
// keyring; never on a headless machine.
test("set_get_remove_round_trip", async (t) => {
  const store = storeFor(process.platform);
  if (!(await store.available())) {
    if (process.env.HOSTX_EXPECT_KEYCHAIN === "1") assert.fail(`HOSTX_EXPECT_KEYCHAIN: no ${store.kind} answers`);
    t.skip(`no ${store.kind} on this machine`);
    return;
  }
  const name = `test-${randomBytes(4).toString("hex")}`;
  try {
    await roundTrip(store, name, SECRET);
  } finally {
    await store.remove(name).catch(() => false);
  }
});

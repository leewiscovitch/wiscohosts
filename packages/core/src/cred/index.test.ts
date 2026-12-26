import { test } from "node:test";
import assert from "node:assert/strict";
import type { Credential, Host } from "../types.ts";
import type { Exec, ExecOptions } from "./exec.ts";
import { secretFor, splitCommand, storeFor, type SecretStore } from "./index.ts";

function cred(extra: Partial<Credential>): Credential {
  return { name: "vault-pw", user: "svc", store: "keychain", source: "hosts.toml", ...extra };
}

const never = async (): Promise<string> => assert.fail("asked");

function memoryStore(entries: Record<string, string>, available = true): SecretStore {
  const m = new Map(Object.entries(entries));
  return {
    kind: "test",
    available: async () => available,
    get: async (n) => m.get(n),
    set: async (n, s) => void m.set(n, s),
    remove: async (n) => m.delete(n),
  };
}

test("keychain_reads_the_store", async () => {
  assert.equal(await secretFor(cred({}), never, { store: memoryStore({ "vault-pw": "s3" }) }), "s3");
  await assert.rejects(secretFor(cred({}), never, { store: memoryStore({}) }), {
    message: "cred: read the password of 'vault-pw': none stored (hostx cred set vault-pw)",
  });
});

test("headless_linux_names_prompt_and_command", async () => {
  // admin's case: no secret-tool, or no session bus.
  const noBus: Exec = async () => ({ code: 1, stdout: "", stderr: "Cannot autolaunch D-Bus without X11 $DISPLAY" });
  await assert.rejects(secretFor(cred({}), never, { platform: "linux", exec: noBus }), (e: Error) => {
    assert.match(e.message, /^cred: read the password of 'vault-pw': no keychain on this machine/);
    assert.match(e.message, /store = "prompt"/);
    assert.match(e.message, /store = "command"/);
    return true;
  });
});

test("prompt_asks_with_the_account", async () => {
  const asked: string[] = [];
  const secret = await secretFor(cred({ store: "prompt", domain: "EXAMPLE" }), async (q) => (asked.push(q), "typed"));
  assert.equal(secret, "typed");
  assert.deepEqual(asked, ["Password of EXAMPLE\\svc (vault-pw): "]);
});

test("command_store_takes_the_first_line", async () => {
  const seen: { argv: string[]; options?: ExecOptions }[] = [];
  const exec: Exec = async (argv, options) => (seen.push({ argv, options }), { code: 0, stdout: "first\r\nsecond\n", stderr: "" });
  const c = cred({ store: "command", command: `pass show "lab/web 1" --field 'pw x'` });
  assert.equal(await secretFor(c, never, { exec }), "first");
  assert.deepEqual(seen[0]!.argv, ["pass", "show", "lab/web 1", "--field", "pw x"]);
  assert.equal(seen[0]!.options?.input, undefined); // stdin is the terminal's: it may ask to be unlocked
  assert.equal(seen[0]!.options?.stderr, "inherit");
});

test("command_store_failure_names_the_credential_not_the_command_output", async () => {
  const out = "s3cret-from-a-broken-tool";
  const failing: Exec = async () => ({ code: 2, stdout: out, stderr: "" });
  await assert.rejects(secretFor(cred({ store: "command", command: "pw-tool get x" }), never, { exec: failing }), (e: Error) => {
    assert.equal(e.message, "cred: read the password of 'vault-pw': its command exited 2");
    assert.ok(!e.message.includes(out));
    return true;
  });
  const empty: Exec = async () => ({ code: 0, stdout: "\nsecond", stderr: "" });
  await assert.rejects(secretFor(cred({ store: "command", command: "pw-tool" }), never, { exec: empty }), /its command printed nothing$/);
  const missing: Exec = async () => {
    throw Object.assign(new Error("spawn"), { code: "ENOENT" });
  };
  await assert.rejects(secretFor(cred({ store: "command", command: "pw-tool" }), never, { exec: missing }), /pw-tool is not on the PATH$/);
  await assert.rejects(secretFor(cred({ store: "command", command: "pw 'x" }), never, { exec: missing }), /its command can't be read: an open ' quote$/);
});

const awsHost: Host = {
  name: "app-1",
  group: "web",
  via: "ssm",
  source: "hosts.toml",
  instance: "i-0123456789abcdef0",
  aws_profile: "example",
  aws_region: "eu-example-1",
  credentials: ["vault-pw"],
};

test("ec2_password_from_aws", async () => {
  const seen: { argv: string[]; options?: ExecOptions }[] = [];
  const exec: Exec = async (argv, options) => (
    seen.push({ argv, options }),
    { code: 0, stdout: JSON.stringify({ InstanceId: "i-0123456789abcdef0", PasswordData: "pa$$ é", Timestamp: "x" }), stderr: "" }
  );
  const c = cred({ store: "ec2", key_file: "/keys/example.pem" });
  assert.equal(await secretFor(c, never, { exec, host: awsHost }), "pa$$ é");
  assert.equal(seen[0]!.argv.slice(0, 3).join(" "), "aws ec2 get-password-data");
  assert.ok(seen[0]!.argv.includes("/keys/example.pem"));
  assert.equal(seen[0]!.options?.stderr, "inherit"); // AWS's own words (a sign-in, a denied call) reach the user
});

test("ec2_password_failures", async () => {
  const c = cred({ store: "ec2", key_file: "/keys/example.pem" });
  await assert.rejects(secretFor(c, never), /store = "ec2" needs the host it is for$/);
  const empty: Exec = async () => ({ code: 0, stdout: '{"PasswordData": ""}', stderr: "" });
  await assert.rejects(secretFor(c, never, { exec: empty, host: awsHost }), /AWS has no password for i-0123456789abcdef0 yet/);
  const denied: Exec = async () => ({ code: 254, stdout: "", stderr: "" });
  await assert.rejects(secretFor(c, never, { exec: denied, host: awsHost }), {
    message: "cred: read the password of 'vault-pw': aws exited 254 (its own message is above)",
  });
  const missing: Exec = async () => {
    throw Object.assign(new Error("spawn"), { code: "ENOENT" });
  };
  await assert.rejects(secretFor(c, never, { exec: missing, host: awsHost }), /aws is not on the PATH$/);
  const garbage: Exec = async () => ({ code: 0, stdout: "not json", stderr: "" });
  await assert.rejects(secretFor(c, never, { exec: garbage, host: awsHost }), /aws's answer is not the JSON expected$/);
});

test("split_command_words", () => {
  assert.deepEqual(splitCommand("a  b\tc"), ["a", "b", "c"]);
  assert.deepEqual(splitCommand(`a"b c"d 'e "f' g\\ h "\\"\\\\"`), ["ab cd", 'e "f', "g h", '"\\']);
  assert.deepEqual(splitCommand("''"), [""]);
  assert.throws(() => splitCommand("   "), /empty/);
  assert.throws(() => splitCommand('a "b'), /open " quote/);
});

test("store_for_each_platform", () => {
  assert.equal(storeFor("win32").kind, "Credential Manager");
  assert.equal(storeFor("darwin").kind, "Keychain");
  assert.equal(storeFor("linux").kind, "Secret Service");
  assert.equal(storeFor("freebsd").kind, "Secret Service");
});

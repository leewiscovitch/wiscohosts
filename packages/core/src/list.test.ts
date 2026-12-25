import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadList } from "./list.ts";
import type { ListError } from "./types.ts";

// The tests run from src/ or from the compiled copy in .build/: the fixtures are found by walking up.
function fixture(name: string): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, "packages", "core", "test", "fixtures", name);
    if (existsSync(candidate)) return candidate;
    const up = dirname(dir);
    if (up === dir) throw new Error(`fixture ${name} not found`);
    dir = up;
  }
}

function err(file: string, where: string, what: string): ListError {
  return { file, where, what };
}

const PLAIN = 'not a plain name: letters, digits, ".", "_" and "-", starting with a letter or digit, at most 63';
const PASSWORD = "a password is never written here: use `hostx cred set`";

test("reads_the_design_example", () => {
  const dir = fixture("design-example");
  const file = join(dir, "hosts.toml");
  const list = loadList(dir);
  assert.deepEqual(list.errors, []);
  assert.deepEqual(list.files, [file]);
  assert.deepEqual(list.credentials, [
    { name: "domain-admin", user: "svc-admin", domain: "EXAMPLE", store: "keychain", source: file },
    { name: "db-local", user: "dbadmin", store: "prompt", source: file },
  ]);
  assert.deepEqual(list.hosts, [
    {
      name: "web-1", group: "web", via: "ssm", source: file,
      instance: "i-0123456789abcdef0", aws_profile: "example", aws_region: "eu-example-1",
      ssh_user: "Administrator", credentials: ["domain-admin"],
    },
    {
      name: "db-1", group: "data", via: "direct", source: file, address: "db-1.example.test",
      aws_profile: "example", aws_region: "eu-example-1",
      credentials: ["db-local", "domain-admin"], rdp: { port: 3389, size: "fit" },
    },
    {
      name: "build-1", group: "hosts", via: "ssh-config", source: file, ssh_host: "build-1",
      aws_profile: "example", aws_region: "eu-example-1", credentials: ["domain-admin"],
    },
  ]);
});

test("defaults_are_per_file", () => {
  const dir = fixture("defaults-per-file");
  const list = loadList(dir);
  assert.deepEqual(list.errors, []);
  assert.deepEqual(list.files, [join(dir, "hosts.toml"), join(dir, "hosts.d", "50-more.toml")]);
  const by = Object.fromEntries(list.hosts.map((h) => [h.name, h]));
  assert.equal(by["web-1"]!.group, "web");
  assert.equal(by["web-1"]!.ssh_user, "admin");
  assert.equal(by["web-2"]!.ssh_user, "deploy");
  assert.equal(by["web-3"]!.group, "hosts");
  assert.equal(by["web-3"]!.ssh_user, undefined);
  assert.equal(by["web-3"]!.source, join(dir, "hosts.d", "50-more.toml"));
});

test("unknown_key_is_an_error", () => {
  const dir = fixture("unknown-key");
  const file = join(dir, "hosts.toml");
  assert.deepEqual(loadList(dir).errors, [
    err(file, "colour", "unknown key"),
    err(file, "defaults.viaa", "unknown key"),
    err(file, "credential.a.port", "unknown key"),
    err(file, "host.web-1.adress", "unknown key"),
    err(file, "host.web-1.rdp.scale", "unknown key"),
  ]);
});

test("missing_key_for_via_is_an_error", () => {
  const dir = fixture("missing-key-for-via");
  const file = join(dir, "hosts.toml");
  const list = loadList(dir);
  assert.deepEqual(list.errors, [
    err(file, "host.d", 'address is required with via = "direct"'),
    err(file, "host.s", 'aws_profile is required with via = "ssm"'),
    err(file, "host.s", 'aws_region is required with via = "ssm"'),
    err(file, "host.r.relay", "must hold {host} and {port}"),
    err(file, "host.c", 'ssh_host is required with via = "ssh-config"'),
    err(file, "host.n", "via is required: direct, ssm, relay or ssh-config"),
  ]);
  assert.deepEqual(list.hosts.map((h) => h.name), ["ok"]);
});

test("rejects_names_that_are_not_plain", () => {
  const dir = fixture("names-not-plain");
  const file = join(dir, "hosts.toml");
  const list = loadList(dir);
  assert.deepEqual(list.errors, [
    err(file, 'credential."-x"', PLAIN),
    err(file, 'host."-oProxyCommand=touch x"', PLAIN),
    err(file, 'host."../x"', PLAIN),
    err(file, 'host."a b"', PLAIN),
    err(file, "host.web-1.address", "not a host name or an address"),
    err(file, "host.web-2.ssh_host", PLAIN),
  ]);
  assert.deepEqual(list.hosts, []);
  assert.deepEqual(list.credentials, []);
});

test("same_name_twice_names_both_files", () => {
  const dir = fixture("same-name-twice");
  const first = join(dir, "hosts.toml");
  const a = join(dir, "hosts.d", "10-a.toml");
  const b = join(dir, "hosts.d", "20-b.toml");
  const list = loadList(dir);
  assert.deepEqual(list.errors, [
    err(a, "host.web-1", `also in ${first}`),
    err(b, "credential.c", `also in ${a}`),
  ]);
  assert.equal(list.hosts.length, 1);
  assert.equal(list.hosts[0]!.address, "web-1.example.test");
  assert.equal(list.credentials[0]!.user, "a");
});

test("unknown_credential_is_an_error", () => {
  const dir = fixture("unknown-credential");
  const file = join(dir, "hosts.toml");
  assert.deepEqual(loadList(dir).errors, [
    err(file, "host.web-1.credential", 'no credential is named "nobody"'),
  ]);
});

test("credential_string_or_list", () => {
  const dir = fixture("credential-string-or-list");
  const file = join(dir, "hosts.toml");
  const list = loadList(dir);
  assert.deepEqual(list.errors, [
    err(file, "credential.bad-command", 'command is required with store = "command"'),
    err(file, "credential.bad-ec2", 'key_file is required with store = "ec2"'),
    err(file, "credential.bad-store.store", "must be keychain, prompt, command or ec2"),
    err(file, "host.d.credential", "must be a credential's name or a list of names"),
  ]);
  const by = Object.fromEntries(list.hosts.map((h) => [h.name, h.credentials]));
  assert.deepEqual(by, { a: ["one"], b: ["two", "one", "three"], c: [] });
  const creds = Object.fromEntries(list.credentials.map((c) => [c.name, c]));
  assert.equal(creds["one"]!.store, "keychain");
  assert.equal(creds["two"]!.command, "pass show example/two");
  assert.equal(creds["three"]!.key_file, "~/keys/example.pem");
});

test("bad_toml_is_one_error_with_its_line", () => {
  const dir = fixture("bad-toml");
  const list = loadList(dir);
  assert.equal(list.errors.length, 1);
  assert.deepEqual(list.errors[0], err(join(dir, "hosts.toml"), "line 3", "invalid value"));
  assert.deepEqual(list.hosts, []);
});

test("no_files_is_an_empty_list_without_errors", () => {
  assert.deepEqual(loadList(fixture("no-files")), { hosts: [], credentials: [], errors: [], files: [] });
  const missing = join(fixture("no-files"), "not-there");
  assert.deepEqual(loadList(missing), { hosts: [], credentials: [], errors: [], files: [] });
});

test("a_password_key_is_refused", () => {
  const dir = fixture("password-key");
  const file = join(dir, "hosts.toml");
  assert.deepEqual(loadList(dir).errors, [
    err(file, "credential.a.password", PASSWORD),
    err(file, "host.web-1.password", PASSWORD),
  ]);
});

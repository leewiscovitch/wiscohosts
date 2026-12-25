import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sshConfigHostNames } from "./sshconfig.ts";
import { mergeSshHosts } from "./list.ts";
import type { Host, List } from "./types.ts";

// The tests run from src/ or from the compiled copy in .build/: the fixtures are found by walking up.
function fixture(name: string): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, "packages", "core", "test", "fixtures", "ssh", name);
    if (existsSync(candidate)) return candidate;
    const up = dirname(dir);
    if (up === dir) throw new Error(`fixture ${name} not found`);
    dir = up;
  }
}

test("reads_host_lines", () => {
  const names = sshConfigHostNames(join(fixture("basic"), "config"));
  assert.deepEqual(names.slice(0, 2), ["web-1", "web-2"]);
});

test("several_names_on_one_line", () => {
  // `Host a b`, `host` in any case, `Host=a`, a quoted name; a name said twice is listed once.
  assert.deepEqual(sshConfigHostNames(join(fixture("basic"), "config")), [
    "web-1", "web-2", "web-3", "web-4", "web-5", "web-7",
  ]);
});

test("wildcards_are_not_hosts", () => {
  const names = sshConfigHostNames(join(fixture("basic"), "config"));
  for (const left of ["*", "!web-6", "web-6", "db-?", "*.example.test", "!web-8", "web-8"]) {
    assert.ok(!names.includes(left), left);
  }
});

test("follows_include_globs", () => {
  // Globs in name order, *.conf only; a relative path is from the first file's folder, as OpenSSH reads ~/.ssh.
  assert.deepEqual(sshConfigHostNames(join(fixture("globs"), "config")), [
    "first", "a-1", "b-1", "nested-1", "last",
  ]);
});

test("include_with_home", () => {
  const home = fixture("home");
  assert.deepEqual(sshConfigHostNames(join(home, "config"), home), ["via-home", "own"]);
});

test("include_loop_ends", () => {
  assert.deepEqual(sshConfigHostNames(join(fixture("loop"), "config")), ["loop-a", "loop-b"]);
});

test("match_blocks_add_nothing", () => {
  assert.deepEqual(sshConfigHostNames(join(fixture("match"), "config")), ["after-match"]);
});

test("missing_file_is_empty", () => {
  assert.deepEqual(sshConfigHostNames(join(fixture("basic"), "not-there")), []);
});

function host(name: string, extra: Partial<Host> = {}): Host {
  return { name, group: "web", via: "direct", source: "hosts.toml", address: `${name}.example.test`, credentials: [], ...extra };
}

function list(hosts: Host[]): List {
  return { hosts, credentials: [], errors: [], files: ["hosts.toml"] };
}

test("merge_skips_names_the_list_has", () => {
  const merged = mergeSshHosts(list([host("web-1")]), ["web-1", "web-2", "-oProxyCommand=x", "a b"]);
  assert.deepEqual(merged.hosts, [
    host("web-1"),
    { name: "web-2", group: "ssh", via: "ssh-config", ssh_host: "web-2", credentials: [], source: "~/.ssh/config" },
  ]);
  assert.deepEqual(merged.errors, []);
});

test("merge_skips_names_by_ssh_host", () => {
  const build = host("build", { via: "ssh-config", ssh_host: "build-1", address: undefined });
  delete build.address;
  const merged = mergeSshHosts(list([build]), ["build-1", "build-2"]);
  assert.deepEqual(merged.hosts.map((h) => h.name), ["build", "build-2"]);
});

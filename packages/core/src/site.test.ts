import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostHas, loadSite } from "./site.ts";
import type { Host } from "./types.ts";

function setup(toml: string | undefined, ssh: string | undefined): NodeJS.ProcessEnv {
  const root = mkdtempSync(join(tmpdir(), "hostx-site-"));
  const cfg = join(root, "cfg");
  mkdirSync(cfg);
  mkdirSync(join(root, ".ssh"));
  if (toml !== undefined) writeFileSync(join(cfg, "hosts.toml"), toml);
  if (ssh !== undefined) writeFileSync(join(root, ".ssh", "config"), ssh);
  return { HOME: root, HOSTX_CONFIG_DIR: cfg };
}

test("load_site_merges_ssh_hosts_as_the_cli_did", () => {
  const env = setup('[host.alpha]\nvia = "direct"\naddress = "alpha.example"\n', "Host beta\n  HostName beta.example\n");
  const site = loadSite(env, "linux");
  assert.deepEqual(site.list.hosts.map((h) => h.name).sort(), ["alpha", "beta"]);
  assert.equal(site.listHosts, 1);
  assert.equal(site.sshHosts, 1);
  assert.equal(site.dir, env.HOSTX_CONFIG_DIR);
});

test("list_errors_are_returned_not_thrown", () => {
  const env = setup('[host."bad name"]\nvia = "direct"\naddress = "alpha.example"\n', "Host beta\n");
  const site = loadSite(env, "linux");
  assert.ok(site.list.errors.length > 0);
  assert.deepEqual(site.list.hosts.map((h) => h.name), ["beta"]);
  assert.equal(site.listHosts, 0);
});

test("watch_names_the_config_folder_and_ssh_includes", () => {
  const env = setup("", "Include extra.conf\nHost a\n");
  writeFileSync(join(env.HOME!, ".ssh", "extra.conf"), "Host b\n");
  const site = loadSite(env, "linux");
  assert.ok(site.watch.includes(env.HOSTX_CONFIG_DIR!));
  assert.ok(site.watch.includes(join(env.HOSTX_CONFIG_DIR!, "hosts.d")));
  assert.ok(site.watch.includes(join(env.HOME!, ".ssh", "config")));
  assert.ok(site.watch.includes(join(env.HOME!, ".ssh", "extra.conf")));
});

test("host_has_by_via", () => {
  const base = { name: "h", group: "g", source: "x", credentials: [] as string[] };
  assert.deepEqual(hostHas({ ...base, via: "direct" } as Host), { terminal: true, shell: false, files: true, desktop: false });
  assert.equal(hostHas({ ...base, via: "ssm" } as Host).shell, true);
  assert.equal(hostHas({ ...base, via: "direct", rdp: { port: 3389, size: "fit" } } as Host).desktop, true);
});

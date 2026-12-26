import assert from "node:assert/strict";
import { cpSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Api } from "../../src/commands.ts";
import type { TreeNode } from "../../src/model.ts";
import manifest from "../../package.json" with { type: "json" };

const id = `${manifest.publisher}.${manifest.name}`;
const api = async (): Promise<Api> => (await vscode.extensions.getExtension(id)!.activate()) as Api;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The group "files" is run.mjs's host for the files' tests, there only when an sshd is.
const names = (t: TreeNode[]) => t.filter((n) => !(n.kind === "group" && n.name === "files")).map((n) => (n.kind === "group" ? `${n.name}:${n.hosts.map((h) => h.host.name).join(",")}` : n.kind));

export const tests: Record<string, () => Promise<void>> = {
  async tree_shows_the_fixture_groups_and_hosts() {
    const a = await api();
    a.tree.refresh();
    assert.deepEqual(names(a.tree.roots()), ["data:db-1", "web:web-1,web-2", "ssh:plainbox"]);
  },

  async open_terminal_makes_a_terminal_named_after_the_host() {
    const a = await api();
    const t = (await vscode.commands.executeCommand("hostx.openTerminal", "web-1")) as vscode.Terminal;
    assert.ok(t);
    assert.equal(t.name, "web-1");
    const opts = t.creationOptions as vscode.TerminalOptions;
    const args = opts.shellArgs as string[];
    // the system's ssh itself, ending with where the host is (web-1's address in the fixture)
    assert.equal(opts.shellPath, "ssh");
    assert.equal(args[args.length - 1], "web-1.example");
    assert.equal(a.lastTerminal(), t);
    t.dispose();
  },

  async ssm_host_offers_the_shell() {
    const a = await api();
    a.tree.refresh();
    const t = a.tree.roots().find((n) => n.kind === "group" && n.name === "data");
    assert.ok(t && t.kind === "group");
    const item = a.tree.getTreeItem(t.hosts[0]!);
    assert.match(String(item.contextValue), /ssm/);
    const web = a.tree.roots().find((n) => n.kind === "group" && n.name === "web");
    assert.ok(web && web.kind === "group");
    assert.doesNotMatch(String(a.tree.getTreeItem(web.hosts[0]!).contextValue), /ssm/);
  },

  async a_good_save_brings_the_hosts_back() {
    const a = await api();
    const before = { ...process.env };
    const dir = mkdtempSync(join(tmpdir(), "hostx-tree-"));
    cpSync(join(__dirname, "..", "test", "fixtures", "site"), dir, { recursive: true });
    process.env.HOSTX_CONFIG_DIR = dir;
    process.env.HOME = join(dir, "home");
    try {
      a.tree.refresh();
      assert.deepEqual(names(a.tree.roots()), ["data:db-1", "web:web-1,web-2", "ssh:plainbox"]);
      await wait(1500); // the watchers are set up in the background
      const file = join(dir, "hosts.toml");
      const good = readFileSync(file, "utf8");
      writeFileSync(file, good + "\n[host.broken\n");
      await waitFor(() => a.tree.roots()[0]!.kind === "errors");
      assert.deepEqual(names(a.tree.roots()), ["errors"]);
      writeFileSync(file, good);
      await waitFor(() => a.tree.roots()[0]!.kind === "group");
      assert.deepEqual(names(a.tree.roots()), ["data:db-1", "web:web-1,web-2", "ssh:plainbox"]);
    } finally {
      process.env.HOSTX_CONFIG_DIR = before.HOSTX_CONFIG_DIR;
      process.env.HOME = before.HOME;
      a.tree.refresh();
    }
  },

  async copy_ssh_line_puts_hostx_ssh_host_on_the_clipboard() {
    await api();
    await vscode.env.clipboard.writeText("");
    await vscode.commands.executeCommand("hostx.copySshLine", "web-2");
    assert.equal(await vscode.env.clipboard.readText(), "hostx ssh web-2");
  },
};

async function waitFor(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (ok()) return;
    await wait(100);
  }
  assert.fail("the tree didn't change after the save");
}

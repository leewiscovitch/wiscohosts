import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { Api } from "../../src/commands.ts";
import type { HostNode } from "../../src/model.ts";
import type { Tab } from "../../src/desktop/tab.ts";
import manifest from "../../package.json" with { type: "json" };

const id = `${manifest.publisher}.${manifest.name}`;
const api = async (): Promise<Api> => (await vscode.extensions.getExtension(id)!.activate()) as Api;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(f: () => T | undefined, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) assert.fail(`${what}: not in ${ms / 1000} s`);
    await wait(100);
  }
}

function host(a: Api, name: string): HostNode {
  for (const g of a.tree.roots()) if (g.kind === "group") for (const h of g.hosts) if (h.host.name === name) return h;
  throw new Error(`no ${name} in the tree`);
}

// The manifest's `when` for "Open desktop" on a tree item, held against an item's contextValue.
function offered(contextValue: string): boolean {
  const menu = manifest.contributes.menus["view/item/context"].find((m) => m.command === "hostx.openDesktop");
  const re = /^viewItem =~ \/(.*)\/$/.exec(menu!.when)![1]!;
  return new RegExp(re).test(contextValue);
}

export const tests: Record<string, () => Promise<void>> = {
  async open_desktop_is_offered_only_with_an_rdp_table() {
    const a = await api();
    a.tree.refresh();
    assert.equal(offered(String(a.tree.getTreeItem(host(a, "web-2")).contextValue)), true);
    for (const name of ["web-1", "db-1", "plainbox"]) assert.equal(offered(String(a.tree.getTreeItem(host(a, name)).contextValue)), false, name);
    // and the command itself refuses a host with none
    assert.equal(await vscode.commands.executeCommand("hostx.openDesktop", "web-1"), undefined);
  },

  async the_panel_has_the_policy_and_local_resources_only() {
    const a = await api();
    const tab = (await vscode.commands.executeCommand("hostx.openDesktop", "web-2")) as Tab;
    try {
      assert.ok(tab);
      assert.equal(tab.panel.title, "web-2");
      assert.equal(tab.panel.options.retainContextWhenHidden, true);
      const roots = tab.panel.webview.options.localResourceRoots ?? [];
      assert.equal(roots.length, 1);
      assert.match(roots[0]!.path, /\/dist\/page$/);
      const html = tab.panel.webview.html;
      const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? "";
      const src = tab.panel.webview.cspSource;
      assert.ok(csp.startsWith("default-src 'none'; "), csp);
      assert.ok(csp.includes(`script-src ${src} 'wasm-unsafe-eval';`), csp);
      assert.ok(csp.includes("connect-src ws://127.0.0.1:* data:"), csp);
      // nothing remote: every http(s) source in the policy is the webview's own
      for (const m of csp.matchAll(/https?:\/\/\S+/g)) assert.ok(src.split(" ").includes(m[0].replace(/;$/, "")), m[0]);
      assert.doesNotMatch(html, /\{\{/);
      // a second open shows the same tab
      const again = (await vscode.commands.executeCommand("hostx.openDesktop", "web-2")) as Tab;
      assert.equal(again, tab);
      assert.equal(a.desktops.get("web-2"), tab);
    } finally {
      tab?.panel.dispose();
    }
    assert.equal(a.desktops.get("web-2"), undefined);
  },

  // The webview loads the bundle and its WebAssembly under VS Code's own policy and says ready; the host's name
  // doesn't resolve, so the connection fails at the proxy's way in and the proxy is over.
  async the_page_says_ready() {
    const a = await api();
    const tab = (await vscode.commands.executeCommand("hostx.openDesktop", "web-2")) as Tab;
    try {
      await until(() => tab.seen.some((m) => m.type === "ready"), 60_000, "the page's ready");
      const failed = await until(() => tab.seen.find((m) => m.type === "state" && m.state === "failed"), 60_000, "the failed connection");
      assert.ok(failed.type === "state");
      assert.match(failed.detail ?? "", /RDCleanPath \[error 103/);
    } finally {
      tab.panel.dispose();
    }
    assert.equal(a.desktops.get("web-2"), undefined);
  },
};

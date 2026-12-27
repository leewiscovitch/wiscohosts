import assert from "node:assert/strict";
import { cpSync, mkdtempSync, realpathSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Api } from "../../src/commands.ts";
import manifest from "../../package.json" with { type: "json" };

const id = `${manifest.publisher}.${manifest.name}`;
const api = async (): Promise<Api> => (await vscode.extensions.getExtension(id)!.activate()) as Api;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mine = (file: string) => vscode.languages.getDiagnostics(vscode.Uri.file(file)).filter((d) => d.source === "hostx");

async function waitFor(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (ok()) return;
    await wait(100);
  }
  assert.fail(what);
}

// Each test works on a copy of the fixture's site; the process environment is put back after.
async function withSite(body: (a: Api, dir: string) => Promise<void>): Promise<void> {
  const a = await api();
  const before = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "hostx-list-"));
  cpSync(join(__dirname, "..", "test", "fixtures", "site"), dir, { recursive: true });
  process.env.HOSTX_CONFIG_DIR = dir;
  process.env.HOME = join(dir, "home");
  try {
    a.tree.refresh();
    await body(a, dir);
  } finally {
    process.env.HOSTX_CONFIG_DIR = before.HOSTX_CONFIG_DIR;
    process.env.HOME = before.HOME;
    a.tree.refresh();
  }
}

export const tests: Record<string, () => Promise<void>> = {
  async check_list_fills_the_problems() {
    await withSite(async (_a, dir) => {
      const file = join(dir, "hosts.toml");
      writeFileSync(file, readFileSync(file, "utf8") + '\n[host.broken]\nvia = "nowhere"\n');
      await vscode.commands.executeCommand("hostx.checkList");
      await waitFor(() => mine(file).length > 0, "no problem was shown for the broken host");
      const d = mine(file)[0]!;
      assert.match(d.message, /broken/);
      assert.ok(d.range.start.line > 0, "the problem is on the host's own line");
    });
  },

  async mending_the_file_clears_them() {
    await withSite(async (a, dir) => {
      const file = join(dir, "hosts.toml");
      const good = readFileSync(file, "utf8");
      writeFileSync(file, good + '\n[host.broken]\nvia = "nowhere"\n');
      a.tree.refresh();
      await waitFor(() => mine(file).length > 0, "no problem was shown");
      writeFileSync(file, good);
      await vscode.commands.executeCommand("hostx.checkList");
      await waitFor(() => mine(file).length === 0, "the problems stayed after the file was mended");
    });
  },

  async edit_list_opens_hosts_toml() {
    await withSite(async (_a, dir) => {
      const editor = (await vscode.commands.executeCommand("hostx.editList")) as vscode.TextEditor | undefined;
      assert.ok(editor);
      // Windows spells the same file by drive-letter case and short names: compare the real file
    assert.equal(realpathSync.native(editor.document.uri.fsPath).toLowerCase(), realpathSync.native(join(dir, "hosts.toml")).toLowerCase());
    });
  },
};

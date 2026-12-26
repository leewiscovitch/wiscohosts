import assert from "node:assert/strict";
import * as vscode from "vscode";
import type { CliResult } from "../../src/cli.ts";
import manifest from "../../package.json" with { type: "json" };

const id = `${manifest.publisher}.${manifest.name}`;

export const tests: Record<string, () => Promise<void>> = {
  async extension_activates() {
    const ext = vscode.extensions.getExtension(id);
    assert.ok(ext, `${id} is not loaded`);
    await ext.activate();
    assert.equal(ext.isActive, true);
  },

  async bundled_cli_answers_its_version_as_a_child() {
    const r = await vscode.commands.executeCommand<CliResult>("hostx.version");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), `hostx ${manifest.version}`);
  },
};

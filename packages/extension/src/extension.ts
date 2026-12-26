import * as vscode from "vscode";
import { childEnv } from "../../core/src/index.ts";
import { bundledCliPath, cliInvocation, runCli, type CliResult } from "./cli.ts";

// The skeleton: "Open terminal" asks for a host's name and runs `hostx ssh <host>` in a terminal of VS Code's,
// with VS Code's own program as Node; the hidden `hostx.version` runs the bundled CLI as a child.

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("hostx.openTerminal", async (host?: string) => {
      const name = host ?? (await vscode.window.showInputBox({ prompt: "The host's name, as in the list" }));
      if (name === undefined || name.trim() === "") return;
      const inv = cliInvocation(process.execPath, bundledCliPath(), ["ssh", name.trim()]);
      const terminal = vscode.window.createTerminal({
        name: `hostx: ${name.trim()}`,
        shellPath: inv.file,
        shellArgs: inv.args,
        env: { ...childEnv(process.env), ...inv.env },
        strictEnv: true,
      });
      terminal.show();
    }),
    vscode.commands.registerCommand("hostx.version", async (): Promise<CliResult> => {
      const r = await runCli(["--version"]);
      if (r.code === 0) void vscode.window.showInformationMessage(r.stdout.trim());
      else void vscode.window.showErrorMessage("The bundled hostx didn't answer. The log channel \"Hosts\" has its line.");
      return r;
    }),
  );
}

export function deactivate(): void {}

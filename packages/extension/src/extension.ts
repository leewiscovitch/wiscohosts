import * as vscode from "vscode";
import { runCli, type CliResult } from "./cli.ts";
import { terminalLaunch } from "./terminal.ts";

// The skeleton: "Open terminal" asks for a host's name and runs the system's ssh in a terminal of VS Code's, with
// the command line `hostx ssh <host>` would run; the hidden `hostx.version` runs the bundled CLI as a child.

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("hostx.openTerminal", async (host?: string) => {
      const name = host ?? (await vscode.window.showInputBox({ prompt: "The host's name, as in the list" }));
      if (name === undefined || name.trim() === "") return;
      const launch = await terminalLaunch(name.trim(), "ssh");
      if ("message" in launch) {
        void vscode.window.showErrorMessage(launch.message);
        return;
      }
      const terminal = vscode.window.createTerminal({
        name: `hostx: ${launch.name}`,
        shellPath: launch.shellPath,
        shellArgs: launch.shellArgs,
        env: launch.env,
        strictEnv: true,
      });
      terminal.show();
    }),
    vscode.commands.registerCommand("hostx.version", async (): Promise<CliResult> => {
      const r = await runCli(["--version"]);
      if (r.code === 0) void vscode.window.showInformationMessage(r.stdout.trim());
      else void vscode.window.showErrorMessage("The bundled hostx didn't answer. Reinstall the extension, then try again.");
      return r;
    }),
  );
}

export function deactivate(): void {}

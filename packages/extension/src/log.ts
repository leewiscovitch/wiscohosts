import * as vscode from "vscode";

// The log channel "Hosts": the operator's lines. Never a secret.
let channel: vscode.OutputChannel | undefined;

export function log(line: string): void {
  channel ??= vscode.window.createOutputChannel("Hosts");
  channel.appendLine(`${new Date().toISOString()} ${line}`);
}

export function showLog(): void {
  channel?.show(true);
}

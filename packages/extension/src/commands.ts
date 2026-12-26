import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Host } from "../../core/src/index.ts";
import { runCli } from "./cli.ts";
import { log, showLog } from "./log.ts";
import { listErrors, sentence } from "./messages.ts";
import type { HostNode } from "./model.ts";
import { terminalLaunch } from "./terminal.ts";
import type { HostTree } from "./tree.ts";

// A terminal of VS Code's running the system's ssh (or aws, for SSM's shell) itself: proof 2. A second call on the
// same host makes a second terminal.
export function openTerminal(host: Host, kind: "ssh" | "shell"): Promise<vscode.Terminal | undefined> {
  return openTerminalNamed(host.name, kind);
}

async function openTerminalNamed(hostName: string, kind: "ssh" | "shell"): Promise<vscode.Terminal | undefined> {
  const launch = await terminalLaunch(hostName, kind);
  if ("message" in launch) {
    log(launch.message);
    void vscode.window.showErrorMessage(launch.message);
    return undefined;
  }
  try {
    const terminal = vscode.window.createTerminal({
      name: launch.name,
      shellPath: launch.shellPath,
      shellArgs: launch.shellArgs,
      env: launch.env,
      strictEnv: true,
    });
    terminal.show();
    return terminal;
  } catch (e) {
    const message = sentence(kind === "shell" ? "SSM shell" : "terminal", hostName, e);
    log(message);
    void vscode.window.showErrorMessage(message);
    return undefined;
  }
}

function nameOf(arg: HostNode | string | undefined): string | undefined {
  if (arg === undefined) return undefined;
  return typeof arg === "string" ? arg : arg.host.name;
}

export interface Api {
  tree: HostTree;
  lastTerminal(): vscode.Terminal | undefined;
}

export function register(context: vscode.ExtensionContext, tree: HostTree): Api {
  let last: vscode.Terminal | undefined;
  const reg = (id: string, fn: (...args: never[]) => unknown): void => {
    context.subscriptions.push(vscode.commands.registerCommand(id, fn as (...args: unknown[]) => unknown));
  };

  reg("hostx.openTerminal", async (arg?: HostNode | string) => {
    const name = nameOf(arg) ?? (await pickHost(tree))?.name;
    if (name !== undefined) last = (await openTerminalNamed(name, "ssh")) ?? last;
    return last;
  });
  reg("hostx.openShell", async (arg?: HostNode | string) => {
    const name = nameOf(arg) ?? (await pickHost(tree, (h) => h.via === "ssm"))?.name;
    if (name !== undefined) last = (await openTerminalNamed(name, "shell")) ?? last;
    return last;
  });
  reg("hostx.copySshLine", async (arg?: HostNode | string) => {
    const name = nameOf(arg) ?? (await pickHost(tree))?.name;
    if (name === undefined) return;
    await vscode.env.clipboard.writeText(`hostx ssh ${name}`);
    void vscode.window.showInformationMessage(`Copied "hostx ssh ${name}".`);
  });
  reg("hostx.refresh", () => tree.refresh());
  reg("hostx.editList", async () => {
    const dir = tree.current().dir;
    const file = join(dir, "hosts.toml");
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, '# One [host.<name>] table per host; see "hostx help".\n', { flag: "wx" });
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  });
  reg("hostx.checkList", async () => {
    try {
      const r = await runCli(["check"]);
      log(`check: exit ${r.code}\n${r.stdout}${r.stderr}`);
      if (r.code === 0) void vscode.window.showInformationMessage("The list is fine.");
      else {
        const n = tree.refresh().list.errors.length;
        void vscode.window.showErrorMessage(n > 0 ? listErrors(n) : "The list check didn't finish. Open the Hosts log to see why.");
        showLog();
      }
    } catch (e) {
      log(`check: ${e instanceof Error ? e.message : String(e)}`);
      void vscode.window.showErrorMessage("The list check didn't run. Reinstall the extension, then try again.");
    }
  });
  reg("hostx.connect", async () => {
    const host = await pickHost(tree);
    if (host === undefined) return;
    const actions = [
      { label: "Open terminal", id: "hostx.openTerminal" },
      ...(host.via === "ssm" ? [{ label: "Open SSM shell", id: "hostx.openShell" }] : []),
      { label: "Copy hostx ssh line", id: "hostx.copySshLine" },
    ];
    const action = await vscode.window.showQuickPick(actions, { placeHolder: host.name });
    if (action !== undefined) await vscode.commands.executeCommand(action.id, host.name);
  });

  return { tree, lastTerminal: () => last };
}

async function pickHost(tree: HostTree, filter: (h: Host) => boolean = () => true): Promise<Host | undefined> {
  const hosts = tree.current().list.hosts.filter(filter);
  if (hosts.length === 0) {
    void vscode.window.showInformationMessage('No host to pick. Open "Hosts: edit the list" to add one.');
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(
    hosts.map((h) => ({ label: h.name, detail: `${h.group}, ${h.via}`, host: h })),
    { placeHolder: "Host" },
  );
  return pick?.host;
}

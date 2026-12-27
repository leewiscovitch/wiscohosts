import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import * as vscode from "vscode";
import type { Host } from "../../core/src/index.ts";
import { runCli } from "./cli.ts";
import { causeOf } from "./files/causes.ts";
import { stderrOf } from "./files/provider.ts";
import type { Sessions } from "./files/sessions.ts";
import { toUri } from "./files/uri.ts";
import { log, showLog } from "./log.ts";
import { filesSentence, listErrors, sentence } from "./messages.ts";
import { listFileChoices } from "./editlist.ts";
import type { HostNode } from "./model.ts";
import { terminalLaunch } from "./terminal.ts";
import type { HostTree } from "./tree.ts";
import { DesktopTabs } from "./desktop/tab.ts";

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
  sessions: Sessions;
  desktops: DesktopTabs;
  lastTerminal(): vscode.Terminal | undefined;
}

// "Open files": the host's folder (files_root, else where its SFTP server starts) added to the workspace as a
// folder named after the host, or shown when it is there already. The first folder of a window with none makes
// VS Code start its extensions again: the folder is there afterwards all the same.
async function openFiles(host: Host, sessions: Sessions): Promise<vscode.Uri | undefined> {
  let path: string;
  try {
    path = await sessions.run(host, "read", (c) => c.realpath(host.files_root ?? "."));
  } catch (e) {
    log(`files: open ${host.name}: ${e instanceof Error ? e.message : String(e)}`);
    const c = causeOf(e, stderrOf(host.name), host.name);
    const message = filesSentence(`The files on ${host.name} didn't open`, c);
    const pick = /terminal/i.test(c.next ?? "")
      ? await vscode.window.showErrorMessage(message, "Open terminal")
      : await vscode.window.showErrorMessage(message);
    if (pick === "Open terminal") await openTerminal(host, "ssh");
    return undefined;
  }
  const uri = vscode.Uri.parse(toUri(host.name, path));
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (!folders.some((f) => f.uri.toString() === uri.toString())) {
    const added = new Promise<void>((resolve) => {
      const d = vscode.workspace.onDidChangeWorkspaceFolders(() => (d.dispose(), resolve()));
      setTimeout(() => (d.dispose(), resolve()), 5000).unref();
    });
    if (!vscode.workspace.updateWorkspaceFolders(folders.length, 0, { uri, name: host.name })) {
      void vscode.window.showErrorMessage(`The files on ${host.name} didn't open: VS Code didn't take the folder. Try again.`);
      return undefined;
    }
    await added;
  }
  await vscode.commands.executeCommand("workbench.view.explorer");
  return uri;
}

// Three commented lines a new list starts with: names of no site.
const EXAMPLE_LIST = `# One [host.<name>] table per host; "hostx help" says the fields. Remove the # to use one.
# [host.example]
# address = "example.invalid"
# [host.web-1]
# address = "web-1.example.invalid"
`;

export function register(context: vscode.ExtensionContext, tree: HostTree, sessions: Sessions): Api {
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
  reg("hostx.openFiles", async (arg?: HostNode | string) => {
    const name = nameOf(arg) ?? (await pickHost(tree))?.name;
    if (name === undefined) return undefined;
    const host = tree.current().list.hosts.find((h) => h.name === name);
    if (host === undefined) {
      void vscode.window.showErrorMessage(`The files on ${name} didn't open: it isn't in the list now. Open "Hosts: read the list again".`);
      return undefined;
    }
    return openFiles(host, sessions);
  });
  reg("hostx.closeFiles", async (arg?: HostNode | string) => {
    const name = nameOf(arg) ?? (await pickHost(tree))?.name;
    if (name !== undefined) sessions.close(name);
  });
  reg("hostx.copySshLine", async (arg?: HostNode | string) => {
    const name = nameOf(arg) ?? (await pickHost(tree))?.name;
    if (name === undefined) return;
    await vscode.env.clipboard.writeText(`hostx ssh ${name}`);
    void vscode.window.showInformationMessage(`Copied "hostx ssh ${name}".`);
  });
  const desktops = new DesktopTabs({
    extensionUri: context.extensionUri,
    dir: () => tree.current().dir,
    credentials: () => tree.current().list.credentials,
    openTerminal: (h) => openTerminal(h, "ssh"),
    openNative: (h) => vscode.commands.executeCommand("hostx.openDesktopNative", h.name),
  });
  context.subscriptions.push({ dispose: () => desktops.closeAll() });
  const hostNamed = (name: string, what: string): Host | undefined => {
    const host = tree.current().list.hosts.find((h) => h.name === name);
    if (host === undefined) void vscode.window.showErrorMessage(`The ${what} on ${name} didn't open: it isn't in the list now. Open "Hosts: read the list again".`);
    return host;
  };
  reg("hostx.openDesktop", async (arg?: HostNode | string) => {
    const name = nameOf(arg) ?? (await pickHost(tree, (h) => h.rdp !== undefined))?.name;
    if (name === undefined) return undefined;
    const host = hostNamed(name, "desktop");
    return host === undefined ? undefined : desktops.open(host);
  });
  // The native client is plan 0.3's T5; until then the command says so.
  reg("hostx.openDesktopNative", async (arg?: HostNode | string) => {
    const name = nameOf(arg) ?? (await pickHost(tree, (h) => h.rdp !== undefined))?.name;
    if (name === undefined) return;
    void vscode.window.showInformationMessage(`The native client isn't in this version yet. Use "Open desktop" for ${name}.`);
  });
  reg("hostx.refresh", () => tree.refresh());
  reg("hostx.editList", async () => {
    const site = tree.current();
    const dir = site.dir;
    const choices = listFileChoices(dir, site.list.files);
    let file = choices[0]!;
    if (choices.length > 1) {
      const pick = await vscode.window.showQuickPick(
        choices.map((f) => ({ label: relative(dir, f), description: existsSync(f) ? undefined : "not made yet", file: f })),
        { placeHolder: "The list's files" },
      );
      if (pick === undefined) return undefined;
      file = pick.file;
    }
    if (!existsSync(file)) {
      const make = "Make it";
      const pick = await vscode.window.showInformationMessage(`There is no list yet (${file}). Make one with two example hosts?`, make);
      if (pick !== make) return undefined;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, EXAMPLE_LIST, { flag: "wx" });
    }
    return vscode.window.showTextDocument(vscode.Uri.file(file));
  });
  reg("hostx.checkList", async () => {
    try {
      const r = await runCli(["check"]);
      log(`check: exit ${r.code}\n${r.stdout}${r.stderr}`);
      const n = tree.refresh().list.errors.length; // the problems follow the reading
      if (r.code === 0 && n === 0) void vscode.window.showInformationMessage("The list is fine.");
      else {
        void vscode.window.showErrorMessage(n > 0 ? listErrors(n) : "The list check didn't finish. Open the Hosts log to see why.");
        if (n > 0) await vscode.commands.executeCommand("workbench.actions.view.problems");
        else showLog();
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
      { label: "Open files", id: "hostx.openFiles" },
      ...(host.rdp !== undefined
        ? [
            { label: "Open desktop", id: "hostx.openDesktop" },
            { label: "Open desktop in the native client", id: "hostx.openDesktopNative" },
          ]
        : []),
      { label: "Copy hostx ssh line", id: "hostx.copySshLine" },
    ];
    const action = await vscode.window.showQuickPick(actions, { placeHolder: host.name });
    if (action !== undefined) await vscode.commands.executeCommand(action.id, host.name);
  });

  return { tree, sessions, desktops, lastTerminal: () => last };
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

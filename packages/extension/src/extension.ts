import * as vscode from "vscode";
import { runCli, type CliResult } from "./cli.ts";
import { register, type Api } from "./commands.ts";
import { HostFiles, openClient } from "./files/provider.ts";
import { Sessions } from "./files/sessions.ts";
import { problemsOf } from "./problems.ts";
import { HostTree } from "./tree.ts";
import { readFileSync } from "node:fs";
import { keptChords } from "./desktop/chords.ts";
import { log } from "./log.ts";

// The Hosts view and its commands, and the hosts' files (hostx://). The list is read again (at most once in
// 300 ms) when a file of the site changes.

export function activate(context: vscode.ExtensionContext): Api {
  const tree = new HostTree();
  context.subscriptions.push(vscode.window.registerTreeDataProvider("hostx.hosts", tree));
  const settings = () => vscode.workspace.getConfiguration("hostx.files");
  const minutes = (): number => Math.max(1, settings().get<number>("idleMinutes", 10));
  const sessions = new Sessions({ open: openClient, idleMs: minutes() * 60_000 });
  context.subscriptions.push(
    { dispose: () => sessions.closeAll() },
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("hostx.files.idleMinutes")) sessions.idleMs = minutes() * 60_000;
    }),
    vscode.workspace.registerFileSystemProvider(
      "hostx",
      new HostFiles({ sessions, hosts: () => tree.current().list.hosts, maxMegabytes: () => settings().get<number>("maxMegabytes", 512) }),
      { isCaseSensitive: true },
    ),
  );
  const api = register(context, tree, sessions);
  // The chords VS Code keeps while the desktop has the keyboard (chords.ts), sent to every tab's page.
  const keeps = (): void => {
    const { kept, unknown } = keptChords(vscode.workspace.getConfiguration("hostx.desktop").get<string[]>("chordsForVsCode"));
    if (unknown.length > 0) log(`settings: hostx.desktop.chordsForVsCode: no such chord: ${unknown.join(", ")}`);
    api.desktops.setKept(kept);
  };
  keeps();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("hostx.desktop.chordsForVsCode")) keeps();
      if (e.affectsConfiguration("hostx.desktop.keyMode")) {
        const mode = vscode.workspace.getConfiguration("hostx.desktop").get<string>("keyMode", "scancode");
        api.desktops.setKeyMode(mode === "unicode" ? "unicode" : "scancode");
      }
    }),
  );

  // The list's errors as problems in their files, redone after every reading of the list.
  const problems = vscode.languages.createDiagnosticCollection("hostx");
  const fill = (): void => {
    problems.clear();
    const by = new Map<string, vscode.Diagnostic[]>();
    for (const p of problemsOf(tree.current().list.errors, (f) => readFileSync(f, "utf8"))) {
      const range = new vscode.Range(p.line, 0, p.line, Number.MAX_SAFE_INTEGER);
      const d = new vscode.Diagnostic(range, p.message, vscode.DiagnosticSeverity.Error);
      d.source = "hostx";
      by.set(p.file, [...(by.get(p.file) ?? []), d]);
    }
    for (const [file, ds] of by) problems.set(vscode.Uri.file(file), ds);
  };
  fill();
  context.subscriptions.push(problems, tree.onDidChangeTreeData(fill));

  let timer: NodeJS.Timeout | undefined;
  const again = (): void => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      tree.refresh();
    }, 300);
  };
  let watchers: vscode.Disposable[] = [];
  const watch = (): void => {
    for (const w of watchers) w.dispose();
    watchers = [];
    const site = tree.current();
    site.watch.forEach((path, i) => {
      // The first path is the config folder (everything in it, hosts.d too); the rest are single files.
      const pattern =
        i === 0
          ? new vscode.RelativePattern(vscode.Uri.file(path), "**")
          : new vscode.RelativePattern(vscode.Uri.file(path.replace(/[\\/][^\\/]*$/, "")), path.replace(/^.*[\\/]/, ""));
      const w = vscode.workspace.createFileSystemWatcher(pattern);
      w.onDidChange(again);
      w.onDidCreate(again);
      w.onDidDelete(again);
      watchers.push(w);
    });
  };
  watch();
  context.subscriptions.push(tree.onDidChangeTreeData(watch)); // a read of another place is watched afresh
  context.subscriptions.push({
    dispose: () => {
      if (timer !== undefined) clearTimeout(timer);
      for (const w of watchers) w.dispose();
    },
  });

  context.subscriptions.push(
    vscode.commands.registerCommand("hostx.version", async (): Promise<CliResult> => {
      const r = await runCli(["--version"]);
      if (r.code === 0) void vscode.window.showInformationMessage(r.stdout.trim());
      else void vscode.window.showErrorMessage("The bundled hostx didn't answer. Reinstall the extension, then try again.");
      return r;
    }),
  );
  return api;
}

export function deactivate(): void {}

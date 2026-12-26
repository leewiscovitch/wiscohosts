import * as vscode from "vscode";
import { runCli, type CliResult } from "./cli.ts";
import { register, type Api } from "./commands.ts";
import { HostTree } from "./tree.ts";

// The Hosts view and its commands; the list is read again (at most once in 300 ms) when a file of the site changes.

export function activate(context: vscode.ExtensionContext): Api {
  const tree = new HostTree();
  context.subscriptions.push(vscode.window.registerTreeDataProvider("hostx.hosts", tree));
  const api = register(context, tree);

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

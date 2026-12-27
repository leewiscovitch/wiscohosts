import * as vscode from "vscode";
import { loadSite, type Site } from "../../core/src/index.ts";
import { listErrors } from "./messages.ts";
import { treeOf, type TreeNode } from "./model.ts";

// The "Hosts" view: groups, hosts, one node for a list with errors, one for no list at all.
export class HostTree implements vscode.TreeDataProvider<TreeNode> {
  private readonly changed = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private site: Site;

  constructor() {
    this.site = loadSite(process.env, process.platform);
  }

  // Reads the list and SSH's names again; the view redraws.
  refresh(): Site {
    this.site = loadSite(process.env, process.platform);
    this.changed.fire(undefined);
    return this.site;
  }

  current(): Site {
    return this.site;
  }

  roots(): TreeNode[] {
    return treeOf(this.site);
  }

  getChildren(node?: TreeNode): TreeNode[] {
    if (node === undefined) return this.roots();
    return node.kind === "group" ? node.hosts : [];
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    switch (node.kind) {
      case "group": {
        const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded);
        item.contextValue = "group";
        return item;
      }
      case "host": {
        const item = new vscode.TreeItem(node.host.name, vscode.TreeItemCollapsibleState.None);
        item.description = node.description;
        item.contextValue = ["host", node.has.shell ? "ssm" : "", node.has.files ? "files" : "", node.has.desktop ? "desktop" : ""].filter(Boolean).join(".");
        item.tooltip = `${node.host.name} (${node.host.group}, ${node.description})`;
        item.command = undefined;
        return item;
      }
      case "errors": {
        const item = new vscode.TreeItem(listErrors(node.count), vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon("warning");
        item.command = { command: "hostx.checkList", title: "Hosts: check the list" };
        item.contextValue = "errors";
        return item;
      }
      case "empty": {
        const item = new vscode.TreeItem("No hosts yet", vscode.TreeItemCollapsibleState.None);
        item.description = node.hint;
        item.command = { command: "hostx.editList", title: "Hosts: edit the list" };
        item.contextValue = "empty";
        return item;
      }
    }
  }
}

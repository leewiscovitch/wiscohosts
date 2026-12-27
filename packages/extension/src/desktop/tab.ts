import { readFileSync } from "node:fs";
import * as vscode from "vscode";
import {
  openPort,
  secretFor,
  startProxy,
  storeFor,
  type Credential,
  type Host,
} from "../../../core/src/index.ts";
import { log } from "../log.ts";
import { certificateChanged, desktopSentence, noDesktop, wrongPassword } from "../messages.ts";
import { Desktop, type DesktopEvent } from "./connect.ts";
import { parseFromPage, type FromPage, type KeyMode, type ToPage } from "./protocol.ts";

// The desktop in a VS Code tab: one webview panel per host (a second "Open desktop" shows the first), titled with
// the host's name, kept when hidden, its page the built dist/page/ and nothing else. Closing the tab closes the
// Desktop: the proxy, its way in's children, the listener. The clipboard's text goes to the page when the tab
// becomes active or VS Code's window is focused with the tab active, and comes back when the page reports one.

export const VIEW_TYPE = "hostx.desktop";

export interface Tab {
  host: Host;
  panel: vscode.WebviewPanel;
  desktop: Desktop;
  seen: FromPage[]; // what the page said, without clipboard texts (for the suite)
}

export interface TabsDeps {
  extensionUri: vscode.Uri;
  dir: () => string; // the list's folder (known_desktops)
  credentials: () => Credential[];
  openTerminal: (host: Host) => unknown;
  openNative: (host: Host) => unknown;
}

const keyMode = (): KeyMode =>
  vscode.workspace.getConfiguration("hostx.desktop").get<string>("keyMode", "scancode") === "unicode" ? "unicode" : "scancode";

function who(c: Credential): string {
  return c.domain === undefined ? c.user : `${c.domain}\\${c.user}`;
}

function cancelled(): Error {
  const e = new Error("no password was given");
  e.name = "Cancelled";
  return e;
}

async function askPassword(prompt: string): Promise<string | undefined> {
  return vscode.window.showInputBox({ prompt, password: true, ignoreFocusOut: true });
}

export class DesktopTabs {
  private readonly tabs = new Map<string, Tab>();
  private readonly deps: TabsDeps;
  private kept: string[] = [];

  constructor(deps: TabsDeps) {
    this.deps = deps;
  }

  get(name: string): Tab | undefined {
    return this.tabs.get(name);
  }

  setKept(chords: string[]): void {
    this.kept = chords;
    for (const t of this.tabs.values()) void t.panel.webview.postMessage({ type: "keep", chords } satisfies ToPage);
  }

  setKeyMode(mode: KeyMode): void {
    for (const t of this.tabs.values()) t.desktop.setKeyMode(mode);
  }

  async open(host: Host): Promise<Tab | undefined> {
    const had = this.tabs.get(host.name);
    if (had !== undefined) {
      had.panel.reveal();
      return had;
    }
    if (host.rdp === undefined) {
      void vscode.window.showErrorMessage(noDesktop(host.name));
      return undefined;
    }
    const cred = await this.pickCredential(host);
    if (cred === undefined) return undefined;
    const tab = this.make(host, cred);
    this.tabs.set(host.name, tab);
    await tab.desktop.connect();
    return tab;
  }

  closeAll(): void {
    for (const t of [...this.tabs.values()]) t.panel.dispose();
  }

  private async pickCredential(host: Host): Promise<Credential | undefined> {
    const all = this.deps.credentials();
    const named = host.credentials.map((n) => all.find((c) => c.name === n)).filter((c): c is Credential => c !== undefined);
    if (named.length === 0) {
      void vscode.window.showErrorMessage(
        `The desktop on ${host.name} didn't open: it names no credential. Add one with "Hosts: edit the list".`,
      );
      return undefined;
    }
    if (named.length === 1) return named[0];
    const pick = await vscode.window.showQuickPick(
      named.map((c) => ({ label: c.name, description: who(c), cred: c })),
      { placeHolder: `Sign in to ${host.name} as` },
    );
    return pick?.cred;
  }

  private make(host: Host, cred: Credential): Tab {
    const pageDir = vscode.Uri.joinPath(this.deps.extensionUri, "dist", "page");
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      host.name,
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [pageDir], enableFindWidget: false },
    );
    panel.webview.html = pageHtml(panel.webview, pageDir, host);
    let lastClip: string | undefined;
    const seen: FromPage[] = [];
    const desktop: Desktop = new Desktop(host, cred, {
      startProxy,
      openPort,
      secret: (c) =>
        secretFor(c, (q) => askPassword(q).then((p) => (p === undefined ? Promise.reject(cancelled()) : p)), { host }),
      ask: askPassword,
      post: (m: ToPage) => void panel.webview.postMessage(m),
      on: (e) => void this.onEvent(tab, e).catch((err: unknown) => log(`desktop: ${host.name}: ${String(err)}`)),
      log,
      dir: this.deps.dir(),
      keyMode,
    });
    const tab: Tab = { host, panel, desktop, seen };
    const sendClipboard = async (): Promise<void> => {
      const text = await vscode.env.clipboard.readText();
      if (text !== lastClip && text !== "") {
        lastClip = text;
        desktop.sendClipboard(text);
      }
    };
    panel.webview.onDidReceiveMessage((raw: unknown) => {
      let m: FromPage;
      try {
        m = parseFromPage(raw);
      } catch (e) {
        log(`desktop: ${host.name}: ${(e as Error).message}`);
        return;
      }
      if (m.type === "clipboard") {
        lastClip = m.text;
        seen.push({ type: "clipboard", text: "" });
      } else seen.push(m);
      if (m.type === "ready") {
        void panel.webview.postMessage({ type: "keep", chords: this.kept } satisfies ToPage);
        if (panel.active) void sendClipboard();
      }
      desktop.onPage(m);
    });
    panel.onDidChangeViewState(() => {
      if (panel.active) void sendClipboard();
    });
    // Text copied in another program while this tab stayed the active editor goes over when VS Code is focused.
    const windowFocus = vscode.window.onDidChangeWindowState((w) => {
      if (w.focused && panel.active) void sendClipboard();
    });
    panel.onDidDispose(() => {
      windowFocus.dispose();
      desktop.close();
      if (this.tabs.get(host.name) === tab) this.tabs.delete(host.name);
      log(`desktop: ${host.name}: the tab closed`);
    });
    return tab;
  }

  private async onEvent(tab: Tab, e: DesktopEvent): Promise<void> {
    const { host, desktop } = tab;
    switch (e.type) {
      case "connected": {
        const typed = desktop.takeTyped();
        if (typed === undefined || desktop.cred.store !== "keychain") return;
        const store = storeFor(process.platform);
        if (!(await store.available())) return;
        const pick = await vscode.window.showInformationMessage(
          `Store the new password of ${who(desktop.cred)} (${desktop.cred.name}) for next time?`,
          "Store it",
        );
        if (pick === "Store it") {
          await store.set(desktop.cred.name, typed);
          log(`desktop: ${host.name}: the new password of ${desktop.cred.name} stored (${store.kind})`);
        }
        return;
      }
      case "clipboard":
        await vscode.env.clipboard.writeText(e.text);
        return;
      case "failed":
      case "ended": {
        const c = e.cause;
        if (c.kind === "disconnected") return;
        if (c.kind === "password" && e.type === "failed" && c.cause === "the password is wrong or has run out") {
          const again = "Type it again";
          const pick = await vscode.window.showErrorMessage(wrongPassword(host.name, who(desktop.cred)), again);
          if (pick !== again) return;
          const p = await askPassword(`The password of ${who(desktop.cred)} for ${host.name}`);
          if (p !== undefined) await desktop.connect(p);
          return;
        }
        if (c.kind === "certificate" && e.seen !== undefined && e.kept !== undefined) {
          const trust = "Trust the new certificate";
          const pick = await vscode.window.showErrorMessage(certificateChanged(host.name, e.kept, e.seen), trust);
          if (pick === trust) await desktop.trust(e.seen);
          return;
        }
        const text = desktopSentence(host.name, e.type, c);
        const actions = c.kind === "kerberos" ? ["Open in the native client"] : /terminal/i.test(c.next ?? "") ? ["Open terminal"] : [];
        const pick = e.type === "failed" ? await vscode.window.showErrorMessage(text, ...actions) : await vscode.window.showInformationMessage(text);
        if (pick === "Open terminal") this.deps.openTerminal(host);
        if (pick === "Open in the native client") this.deps.openNative(host);
        return;
      }
      case "connecting":
      case "cancelled":
        return;
    }
  }
}

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// The built page with its places filled: the webview's own source in the policy, the host, the scale, and a base
// so that page.css and page.js load from dist/page/.
export function pageHtml(webview: vscode.Webview, pageDir: vscode.Uri, host: Host): string {
  const template = readFileSync(vscode.Uri.joinPath(pageDir, "page.html").fsPath, "utf8");
  const base = `${webview.asWebviewUri(pageDir).toString()}/`;
  return template
    .replaceAll("{{source}}", webview.cspSource)
    .replaceAll("{{host}}", escape(host.name))
    .replaceAll("{{scale}}", escape(host.rdp?.size ?? "fit"))
    .replace("<head>", `<head>\n<base href="${escape(base)}">`);
}

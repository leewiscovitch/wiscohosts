import { parseToPage, type FromPage, type ToPage } from "../protocol.ts";

// The one module that differs by place. In VS Code's webview the page talks to the extension through
// acquireVsCodeApi(); as a plain page (the test rig's browser) it posts a "hostx-page" event on the window and
// keeps what it sent in window.hostxSent, where the rig's driver reads it. Both receive through the window's
// "message" event; a message that isn't one of protocol.ts's is dropped with a console line (no value quoted).
// Nothing is kept in the webview's state: the password must never land there.

export interface PageHost {
  post(m: FromPage): void;
  onMessage(f: (m: ToPage) => void): void;
}

interface VsCodeApi {
  postMessage(m: unknown): void;
}

declare global {
  interface Window {
    hostxSent?: FromPage[];
  }
  function acquireVsCodeApi(): VsCodeApi;
}

export function pageHost(): PageHost {
  const vscode = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : undefined;
  return {
    post(m) {
      if (vscode !== undefined) {
        vscode.postMessage(m);
        return;
      }
      (window.hostxSent ??= []).push(m);
      window.dispatchEvent(new CustomEvent("hostx-page", { detail: m }));
    },
    onMessage(f) {
      window.addEventListener("message", (e: MessageEvent) => {
        let m: ToPage;
        try {
          m = parseToPage(e.data);
        } catch (err) {
          console.warn(`hostx: ${(err as Error).message}`);
          return;
        }
        f(m);
      });
    },
  };
}

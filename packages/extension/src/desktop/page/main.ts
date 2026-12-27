import "@devolutions/iron-remote-desktop";
import type { IronError, UserInteraction } from "@devolutions/iron-remote-desktop";
import { Backend, credentialsCallback, displayControl, init } from "@devolutions/iron-remote-desktop-rdp";
import type { KeyMode, ToPage } from "../protocol.ts";
import { makeBar, type Scale } from "./bar.ts";
import { pageHost } from "./host.ts";

// The desktop's page: IronRDP's web component under a bar. The owner (the extension's tab, or the test rig) sends
// `connect` with the proxy's address, its one-time token and the account; the password goes to the component
// through its credentials callback and is dropped here once the connection is up or has failed. The picture
// follows the page's size, resizes gathered for 300 ms. The component's error text goes back whole as `detail`;
// the owner turns it into a sentence. page.html names the host (data-host) and the starting scale (data-scale).

type Connect = Extract<ToPage, { type: "connect" }>;

const RESIZE_GATHER_MS = 300;
// The component's ScreenScale: 1 fits the picture to the element, 3 is real size.
const SCALE: Record<Scale, number> = { fit: 1, real: 3 };
const KINDS = ["General", "WrongPassword", "LogonFailure", "AccessDenied", "RDCleanPath", "ProxyConnect", "NegotiationFailure"];

const host = pageHost();
const body = document.body;
const screen = document.getElementById("screen")!;
const ended = document.getElementById("ended")!;
const endedText = document.getElementById("ended-text")!;

let ui: UserInteraction | undefined;
let connected = false;
let busy = false;
let scale: Scale = body.dataset.scale === "real" ? "real" : "fit";
let keyMode: KeyMode = "scancode";

const bar = makeBar(document.getElementById("bar")!, body.dataset.host ?? "", { scale, keyMode }, {
  ctrlAltDel: () => ui?.ctrlAltDel(),
  windowsKey: () => ui?.metaKey(),
  scale: (s) => {
    scale = s;
    bar.setScale(s);
    ui?.setScale(SCALE[s] as never);
  },
  keyMode: (m) => setKeyMode(m),
  disconnect: () => ui?.shutdown(),
});

function setKeyMode(m: KeyMode): void {
  keyMode = m;
  bar.setKeyMode(m);
  ui?.setKeyboardUnicodeMode(m === "unicode");
}

function detailOf(err: unknown): string {
  const e = err as Partial<IronError> | undefined;
  if (e !== undefined && e !== null && typeof e.backtrace === "function" && typeof e.kind === "function") {
    const kind = KINDS[e.kind() as number] ?? `kind ${String(e.kind())}`;
    const cp = typeof e.rdcleanpathDetails === "function" ? e.rdcleanpathDetails() : undefined;
    const codes =
      cp === undefined
        ? ""
        : ` [${[
            cp.errorCode !== undefined ? `error ${cp.errorCode}` : "",
            cp.httpStatusCode !== undefined ? `http ${cp.httpStatusCode}` : "",
            cp.wsaErrorCode !== undefined ? `wsa ${cp.wsaErrorCode}` : "",
            cp.tlsAlertCode !== undefined ? `tls alert ${cp.tlsAlertCode}` : "",
          ]
            .filter((s) => s !== "")
            .join(", ")}]`;
    return `${kind}${codes}: ${e.backtrace()}`;
  }
  return err instanceof Error ? err.message : String(err);
}

function showEnded(text: string): void {
  endedText.textContent = text;
  ended.hidden = false;
}

async function connect(m: Connect): Promise<void> {
  if (ui === undefined) {
    host.post({ type: "state", state: "failed", detail: "the page isn't ready yet" });
    return;
  }
  if (busy) {
    host.post({ type: "state", state: "failed", detail: "a connection is already open" });
    return;
  }
  busy = true;
  ended.hidden = true;
  setKeyMode(m.keyMode);
  // The account is read once, by the callback; after that this page holds no password.
  let account: { username: string; password: string; domain?: string } | undefined = {
    username: m.user,
    password: m.password,
    ...(m.domain === "" ? {} : { domain: m.domain }),
  };
  const config = ui
    .configBuilder()
    .withDestination("hostx:3389") // the proxy ignores it: it opens the way in it was started for
    .withProxyAddress(m.proxy)
    .withAuthToken(m.token)
    .withDesktopSize({ width: m.width, height: m.height })
    .withExtension(displayControl(true))
    .withExtension(
      credentialsCallback(() => {
        const a = account;
        account = undefined;
        if (a === undefined) throw new Error("the account was already given");
        return a;
      }),
    )
    .build();
  host.post({ type: "state", state: "connecting" });
  bar.setStatus("Connecting…");
  try {
    const info = await ui.connect(config);
    account = undefined;
    connected = true;
    ui.setVisibility(true);
    ui.setScale(SCALE[scale] as never);
    bar.setConnected(true);
    bar.setStatus("");
    host.post({ type: "state", state: "connected" });
    fitNow();
    const end = await info.run();
    finish("ended", end.reason());
  } catch (err) {
    account = undefined;
    finish(connected ? "ended" : "failed", detailOf(err));
  }
}

function finish(state: "ended" | "failed", detail: string): void {
  connected = false;
  busy = false;
  bar.setConnected(false);
  bar.setStatus(state === "ended" ? "Disconnected" : "Not connected");
  ui?.setVisibility(false);
  host.post({ type: "state", state, detail });
  showEnded(state === "ended" ? "The desktop was disconnected." : "The desktop didn't connect.");
}

// The picture follows the page: the screen element's size, gathered for 300 ms, as the desktop's new size.
let resizeTimer: ReturnType<typeof setTimeout> | undefined;
function fitNow(): void {
  if (!connected || ui === undefined) return;
  const r = screen.getBoundingClientRect();
  const w = Math.floor(r.width);
  const h = Math.floor(r.height);
  if (w >= 200 && h >= 200) ui.resize(w, h);
}
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(fitNow, RESIZE_GATHER_MS);
}).observe(screen);

document.getElementById("again")!.addEventListener("click", () => host.post({ type: "ask-reconnect" }));

host.onMessage((m) => {
  switch (m.type) {
    case "connect":
      void connect(m);
      break;
    case "disconnect":
      ui?.shutdown();
      break;
    case "key-mode":
      setKeyMode(m.mode);
      break;
    case "clipboard":
      // The clipboard's text is T4's (it is VS Code's to hand over); a browser's page has none to give.
      console.info("hostx: the clipboard's text isn't carried yet");
      break;
  }
});

async function start(): Promise<void> {
  await init("INFO");
  const el = document.createElement("iron-remote-desktop") as HTMLElement & { module: unknown };
  el.setAttribute("scale", scale);
  el.setAttribute("flexcenter", "true");
  el.module = Backend;
  el.addEventListener("ready", (e) => {
    ui = (e as CustomEvent<{ irgUserInteraction: UserInteraction }>).detail.irgUserInteraction;
    ui.setEnableClipboard(false);
    host.post({ type: "ready" });
  });
  screen.appendChild(el);
}

start().catch((err: unknown) => {
  host.post({ type: "state", state: "failed", detail: `the page didn't start: ${detailOf(err)}` });
});

import type { KeyMode } from "../protocol.ts";

// The bar above the picture: the host's name, the keys the operating system keeps (Ctrl+Alt+Del, the Windows
// key), fit or real size, the key mode, Disconnect. Each button has an id the rig's driver clicks by.

export type Scale = "fit" | "real";

export interface BarActions {
  ctrlAltDel(): void;
  windowsKey(): void;
  scale(s: Scale): void;
  keyMode(m: KeyMode): void;
  disconnect(): void;
}

export interface Bar {
  setScale(s: Scale): void;
  setKeyMode(m: KeyMode): void;
  setConnected(up: boolean): void;
  setStatus(text: string): void;
}

function button(id: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.id = id;
  b.type = "button";
  b.textContent = text;
  b.title = title;
  // The picture keeps the keyboard: a click on the bar must not take the focus from it.
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", onClick);
  return b;
}

export function makeBar(root: HTMLElement, host: string, initial: { scale: Scale; keyMode: KeyMode }, act: BarActions): Bar {
  let scale = initial.scale;
  let keyMode = initial.keyMode;

  const name = document.createElement("span");
  name.className = "host";
  name.textContent = host;

  const cad = button("cad", "Ctrl+Alt+Del", "Send Ctrl+Alt+Del to the desktop", () => act.ctrlAltDel());
  const win = button("win", "Windows key", "Send the Windows key to the desktop", () => act.windowsKey());
  const size = button("scale", "", "", () => act.scale(scale === "fit" ? "real" : "fit"));
  const keys = button("keymode", "", "", () => act.keyMode(keyMode === "scancode" ? "unicode" : "scancode"));
  const bye = button("disconnect", "Disconnect", "End this desktop's connection", () => act.disconnect());

  const status = document.createElement("span");
  status.className = "status";
  status.setAttribute("role", "status");

  root.replaceChildren(name, cad, win, size, keys, bye, status);

  const bar: Bar = {
    setScale(s) {
      scale = s;
      size.textContent = s === "fit" ? "Fit" : "Real size";
      size.title = s === "fit" ? "The picture fits the tab; click for real size" : "The picture at real size; click to fit the tab";
    },
    setKeyMode(m) {
      keyMode = m;
      keys.textContent = m === "scancode" ? "Keys: scancode" : "Keys: unicode";
      keys.title =
        m === "scancode"
          ? "Keys go as the keyboard's positions (the desktop's layout applies); click for unicode"
          : "Keys go as the characters they type here; click for scancode";
    },
    setConnected(up) {
      for (const b of [cad, win, bye]) b.disabled = !up;
    },
    setStatus(text) {
      status.textContent = text;
    },
  };
  bar.setScale(scale);
  bar.setKeyMode(keyMode);
  bar.setConnected(false);
  return bar;
}

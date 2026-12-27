import { chordOf } from "../chords.ts";

// Who gets a key: the desktop or VS Code (chords.ts says why). The component listens for keys on the window, as
// VS Code's webview host does; both are bubble listeners there, so neither can be put first. The gate takes the
// component's two key listeners while it mounts (they are not added to the window), and a capture listener on the
// window, which runs before any bubble listener, hands each key to them and stops it there. A chord VS Code keeps
// goes on instead (to VS Code only), and so does its key-up. While no session is up every key goes on: VS Code's
// own keys work in a tab that shows nothing.

type Listener = (e: KeyboardEvent) => void;

export interface KeyGate {
  // Runs mount() with the window's key listeners taken; true when both of the component's were taken.
  take(mount: () => void, until: Promise<unknown>): Promise<boolean>;
  setKept(chords: readonly string[]): void;
  setActive(on: boolean): void;
}

export function keyGate(): KeyGate {
  const taken: Record<"keydown" | "keyup", Listener[]> = { keydown: [], keyup: [] };
  let kept = new Set<string>();
  let active = false;
  const passed = new Set<string>(); // the codes whose key-down went on to VS Code: their key-up follows

  const gate = (e: KeyboardEvent): void => {
    if (!active || (taken.keydown.length === 0 && taken.keyup.length === 0)) return;
    if (e.type === "keydown") {
      const chord = chordOf(e);
      if (chord !== undefined && kept.has(chord)) {
        passed.add(e.code);
        return;
      }
    } else if (passed.delete(e.code)) return;
    e.stopImmediatePropagation();
    for (const f of taken[e.type as "keydown" | "keyup"]) f.call(window, e);
  };
  window.addEventListener("keydown", gate, true);
  window.addEventListener("keyup", gate, true);

  return {
    async take(mount, until) {
      const add = window.addEventListener;
      window.addEventListener = function (this: Window, type: string, f: unknown, opts?: unknown) {
        if (this === window && (type === "keydown" || type === "keyup") && typeof f === "function" && opts !== true) {
          taken[type].push(f as Listener);
          return;
        }
        return (add as (...a: unknown[]) => void).call(this, type, f, opts);
      } as typeof window.addEventListener;
      try {
        mount();
        await until;
      } finally {
        window.addEventListener = add;
      }
      if (taken.keydown.length === 1 && taken.keyup.length === 1) return true;
      // Not the shape known: the component gets its listeners back and keys go everywhere, as without the gate.
      for (const type of ["keydown", "keyup"] as const) for (const f of taken[type].splice(0)) window.addEventListener(type, f, false);
      return false;
    },
    setKept(chords) {
      kept = new Set(chords);
    },
    setActive(on) {
      active = on;
      if (!on) passed.clear();
    },
  };
}

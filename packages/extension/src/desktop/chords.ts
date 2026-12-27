// The chords VS Code keeps while the desktop tab has the keyboard (no vscode import, no DOM: the page and the
// extension both load this file). VS Code's webview host forwards every key the page gets to VS Code's keybindings
// and its menu bar (Alt alone focuses the menu, Alt+F opens File: no keybinding can stop that), so the page keeps
// the keys itself (page/keys.ts): a key goes to the desktop only, unless it is a chord of the setting
// hostx.desktop.chordsForVsCode, which goes to VS Code only. The default is the one chord that leaves the tab, F1:
// the command palette. What the operating system keeps (Alt+Tab, the Windows key, Ctrl+Alt+Del) never reaches the
// page: the bar has buttons for those. A chord is written as VS Code writes one: modifiers in the order
// ctrl+shift+alt+meta, then the key, lower case ("ctrl+shift+p", "f1", "ctrl+`").

export const DEFAULT_KEPT: readonly string[] = ["f1"];

const MODIFIERS = ["ctrl", "shift", "alt", "meta"] as const;

// KeyboardEvent.code to the key's name; letters, digits and F-keys by rule.
const CODES: Record<string, string> = {
  Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";",
  Quote: "'", Comma: ",", Period: ".", Slash: "/", Tab: "tab", Escape: "escape", Enter: "enter", Space: "space",
  Backspace: "backspace", Delete: "delete", Insert: "insert", Home: "home", End: "end", PageUp: "pageup",
  PageDown: "pagedown", ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
};
const KEYS = new Set([...Object.values(CODES), ..."abcdefghijklmnopqrstuvwxyz0123456789"]);
for (let i = 1; i <= 24; i++) KEYS.add(`f${i}`);

export interface KeyLike {
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

function keyName(code: string): string | undefined {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!.toLowerCase();
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (digit) return digit[1]!;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code.toLowerCase();
  return CODES[code];
}

// The chord a key event is, or undefined for a modifier alone (or a key with no name here).
export function chordOf(e: KeyLike): string | undefined {
  const key = keyName(e.code);
  if (key === undefined) return undefined;
  const mods = MODIFIERS.filter((m) => e[`${m}Key`]);
  return [...mods, key].join("+");
}

// One entry of the setting, in the canonical order, or undefined when it is no chord.
function canonical(s: string): string | undefined {
  const parts = s.trim().toLowerCase().split("+");
  const key = parts.pop();
  if (key === undefined || !KEYS.has(key)) return undefined;
  const mods = new Set(parts);
  if (parts.length !== mods.size || [...mods].some((m) => !(MODIFIERS as readonly string[]).includes(m))) return undefined;
  return [...MODIFIERS.filter((m) => mods.has(m)), key].join("+");
}

// The setting's value: the chords VS Code keeps, and any entry that is no chord (said in the log).
export function keptChords(setting: readonly string[] | undefined): { kept: string[]; unknown: string[] } {
  if (setting === undefined) return { kept: [...DEFAULT_KEPT], unknown: [] };
  const kept: string[] = [];
  const unknown: string[] = [];
  for (const s of setting) {
    const c = canonical(s);
    if (c === undefined) unknown.push(s);
    else if (!kept.includes(c)) kept.push(c);
  }
  return { kept, unknown };
}

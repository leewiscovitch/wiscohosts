// Every message between the desktop tab's owner (the extension, or the test rig) and the page, checked on both
// sides: a message of an unknown type, with a missing or wrong field, or with a key its type doesn't have is
// refused with what and where. A refusal never quotes a value: a connect message carries the password.
// No `vscode` import and no DOM: the page's bundle, the extension and `node --test` all load this file.

export type KeyMode = "scancode" | "unicode";

export type ToPage =
  | {
      type: "connect";
      proxy: string; // ws://127.0.0.1:<port>
      token: string; // 64 hex digits, good for one connection
      user: string;
      domain: string; // "" for a local account
      password: string;
      width: number;
      height: number;
      keyMode: KeyMode;
    }
  | { type: "disconnect" }
  | { type: "clipboard"; text: string }
  | { type: "key-mode"; mode: KeyMode }
  | { type: "keep"; chords: string[] }; // the chords VS Code keeps (chords.ts); every other key goes to the desktop only

export type PageState = "connecting" | "connected" | "ended" | "failed";

export type FromPage =
  | { type: "ready" }
  | { type: "state"; state: PageState; detail?: string }
  | { type: "clipboard"; text: string }
  | { type: "ask-reconnect" };

const TOKEN = /^[0-9a-f]{64}$/;
const PROXY = /^ws:\/\/127\.0\.0\.1:[0-9]{1,5}$/;
const CHORD = /^[a-z0-9+`\-=[\]\\;',./]{1,40}$/;
const KEY_MODES: readonly string[] = ["scancode", "unicode"];
const STATES: readonly string[] = ["connecting", "connected", "ended", "failed"];
const MAX_SIDE = 8192; // RDP's own limit on a desktop's side

type Check = (v: unknown) => boolean;
const str: Check = (v) => typeof v === "string";
const side: Check = (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_SIDE;
const oneOf = (list: readonly string[]): Check => (v) => typeof v === "string" && list.includes(v);

// Each type's fields: required ones, then optional ones.
const TO_PAGE: Record<string, { need: Record<string, Check>; may?: Record<string, Check> }> = {
  connect: {
    need: {
      proxy: (v) => typeof v === "string" && PROXY.test(v),
      token: (v) => typeof v === "string" && TOKEN.test(v),
      user: (v) => typeof v === "string" && v !== "",
      domain: str,
      password: str,
      width: side,
      height: side,
      keyMode: oneOf(KEY_MODES),
    },
  },
  disconnect: { need: {} },
  clipboard: { need: { text: str } },
  "key-mode": { need: { mode: oneOf(KEY_MODES) } },
  keep: { need: { chords: (v) => Array.isArray(v) && v.length <= 64 && v.every((c) => typeof c === "string" && CHORD.test(c)) } },
};

const FROM_PAGE: typeof TO_PAGE = {
  ready: { need: {} },
  state: { need: { state: oneOf(STATES) }, may: { detail: str } },
  clipboard: { need: { text: str } },
  "ask-reconnect": { need: {} },
};

function parse(x: unknown, kinds: typeof TO_PAGE, what: string): Record<string, unknown> {
  if (typeof x !== "object" || x === null || Array.isArray(x)) throw new Error(`desktop: ${what}: not an object`);
  const m = x as Record<string, unknown>;
  const type = m.type;
  if (typeof type !== "string" || !Object.hasOwn(kinds, type)) {
    throw new Error(`desktop: ${what}: no type of its kind${typeof type === "string" ? ` (${JSON.stringify(type.slice(0, 40))})` : ""}`);
  }
  const { need, may = {} } = kinds[type]!;
  for (const key of Object.keys(m)) {
    if (key !== "type" && !Object.hasOwn(need, key) && !Object.hasOwn(may, key)) {
      throw new Error(`desktop: ${what}: ${type}: ${JSON.stringify(key.slice(0, 40))} is no field of it`);
    }
  }
  for (const [key, ok] of Object.entries(need)) {
    if (!Object.hasOwn(m, key)) throw new Error(`desktop: ${what}: ${type}: ${key} is missing`);
    if (!ok(m[key])) throw new Error(`desktop: ${what}: ${type}: ${key} is not what it must be`);
  }
  for (const [key, ok] of Object.entries(may)) {
    if (Object.hasOwn(m, key) && !ok(m[key])) throw new Error(`desktop: ${what}: ${type}: ${key} is not what it must be`);
  }
  return m;
}

export function parseToPage(x: unknown): ToPage {
  return parse(x, TO_PAGE, "a message to the page") as unknown as ToPage;
}

export function parseFromPage(x: unknown): FromPage {
  return parse(x, FROM_PAGE, "the page's message") as unknown as FromPage;
}

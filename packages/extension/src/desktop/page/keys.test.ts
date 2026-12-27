import { strict as assert } from "node:assert";
import { beforeEach, test } from "node:test";
import { keyGate, type KeyGate } from "./keys.ts";

// The gate against a window of Node's own EventTarget: listeners run in the order they were added, and the gate's
// is added first, as on the page (where it is also a capture listener).

type Fake = EventTarget & { addEventListener: EventTarget["addEventListener"] };

function key(type: "keydown" | "keyup", code: string, mods: { ctrl?: boolean; shift?: boolean } = {}): Event {
  return Object.assign(new Event(type, { cancelable: true }), {
    code,
    key: code,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    altKey: false,
    metaKey: false,
  });
}

let win: Fake;
let gate: KeyGate;
let component: string[];
let vscode: string[];

async function mounted(): Promise<boolean> {
  return gate.take(() => {
    win.addEventListener("keydown", (e) => component.push(`down ${(e as KeyboardEvent).code}`));
    win.addEventListener("keyup", (e) => component.push(`up ${(e as KeyboardEvent).code}`));
    win.addEventListener("resize", () => {});
  }, Promise.resolve());
}

beforeEach(() => {
  win = new EventTarget() as Fake;
  (globalThis as { window?: unknown }).window = win;
  component = [];
  vscode = [];
  gate = keyGate();
  // VS Code's webview host: a listener added before the page's scripts in the browser, here after the gate.
  win.addEventListener("keydown", (e) => vscode.push(`down ${(e as KeyboardEvent).code}`));
  win.addEventListener("keyup", (e) => vscode.push(`up ${(e as KeyboardEvent).code}`));
});

test("a_key_goes_to_the_desktop_only", async () => {
  assert.equal(await mounted(), true);
  gate.setActive(true);
  win.dispatchEvent(key("keydown", "KeyP", { ctrl: true }));
  win.dispatchEvent(key("keyup", "KeyP", { ctrl: true }));
  assert.deepEqual(component, ["down KeyP", "up KeyP"]);
  assert.deepEqual(vscode, []);
});

test("a_kept_chord_goes_to_vs_code_only_with_its_key_up", async () => {
  await mounted();
  gate.setKept(["f1"]);
  gate.setActive(true);
  win.dispatchEvent(key("keydown", "F1"));
  win.dispatchEvent(key("keyup", "F1"));
  assert.deepEqual(component, []);
  assert.deepEqual(vscode, ["down F1", "up F1"]);
});

test("with_no_session_every_key_goes_on", async () => {
  await mounted();
  win.dispatchEvent(key("keydown", "KeyA"));
  assert.deepEqual(vscode, ["down KeyA"]);
  assert.deepEqual(component, []);
  gate.setActive(true);
  gate.setActive(false);
  win.dispatchEvent(key("keydown", "KeyB"));
  assert.deepEqual(vscode, ["down KeyA", "down KeyB"]);
});

test("a_component_of_another_shape_gets_its_listeners_back", async () => {
  const ok = await gate.take(() => {
    win.addEventListener("keydown", (e) => component.push(`down ${(e as KeyboardEvent).code}`));
  }, Promise.resolve());
  assert.equal(ok, false);
  gate.setActive(true);
  win.dispatchEvent(key("keydown", "KeyA"));
  assert.deepEqual(vscode, ["down KeyA"]);
  assert.deepEqual(component, ["down KeyA"]);
});

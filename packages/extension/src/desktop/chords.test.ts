import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chordOf, DEFAULT_KEPT, keptChords } from "./chords.ts";

// The compiled test runs from the repository's root; the manifest is read from the source tree.
const manifest = JSON.parse(readFileSync(join(process.cwd(), "packages", "extension", "package.json"), "utf8"));

const key = (code: string, mods: Partial<Record<"ctrlKey" | "shiftKey" | "altKey" | "metaKey", boolean>> = {}) => ({
  code,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});

test("a_key_event_names_its_chord", () => {
  assert.equal(chordOf(key("F1")), "f1");
  assert.equal(chordOf(key("KeyP", { ctrlKey: true, shiftKey: true })), "ctrl+shift+p");
  assert.equal(chordOf(key("Backquote", { ctrlKey: true })), "ctrl+`");
  assert.equal(chordOf(key("Digit1", { altKey: true })), "alt+1");
  assert.equal(chordOf(key("Tab", { ctrlKey: true })), "ctrl+tab");
  assert.equal(chordOf(key("PageDown", { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true })), "ctrl+shift+alt+meta+pagedown");
  // a modifier alone is no chord: it never goes to VS Code
  for (const m of ["ShiftLeft", "ControlRight", "AltLeft", "MetaLeft", "AltRight"]) assert.equal(chordOf(key(m, { altKey: true })), undefined);
});

test("kept_chords_from_the_setting", () => {
  assert.deepEqual(keptChords(["Ctrl+Shift+P", "f1", "shift+ctrl+tab", "nonsense+x", "ctrl+"]), {
    kept: ["ctrl+shift+p", "f1", "ctrl+shift+tab"],
    unknown: ["nonsense+x", "ctrl+"],
  });
  assert.deepEqual(keptChords(undefined), { kept: [...DEFAULT_KEPT], unknown: [] });
  assert.deepEqual(DEFAULT_KEPT, ["f1"]);
});

test("the_setting_in_the_manifest", () => {
  const p = manifest.contributes.configuration.properties["hostx.desktop.chordsForVsCode"];
  assert.equal(p.type, "array");
  assert.deepEqual(p.default, [...DEFAULT_KEPT]);
  assert.equal(manifest.contributes.keybindings, undefined); // the page keeps the keys from VS Code, not bindings
});

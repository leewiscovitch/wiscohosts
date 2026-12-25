import { test } from "node:test";
import assert from "node:assert/strict";
import { configDir } from "./paths.ts";

test("linux_uses_xdg_config_home", () => {
  assert.equal(configDir({ HOME: "/home/u", XDG_CONFIG_HOME: "/home/u/.cfg" }, "linux"), "/home/u/.cfg/hostx");
});

test("linux_without_xdg_uses_dot_config", () => {
  assert.equal(configDir({ HOME: "/home/u" }, "linux"), "/home/u/.config/hostx");
  assert.equal(configDir({ HOME: "/home/u", XDG_CONFIG_HOME: "" }, "linux"), "/home/u/.config/hostx");
});

test("darwin_uses_dot_config", () => {
  assert.equal(configDir({ HOME: "/Users/u" }, "darwin"), "/Users/u/.config/hostx");
});

test("windows_uses_appdata", () => {
  assert.equal(
    configDir({ APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "win32"),
    "C:\\Users\\u\\AppData\\Roaming\\hostx",
  );
});

test("hostx_config_dir_wins", () => {
  for (const platform of ["linux", "darwin", "win32"] as const) {
    assert.equal(
      configDir({ HOME: "/home/u", APPDATA: "C:\\x", XDG_CONFIG_HOME: "/y", HOSTX_CONFIG_DIR: "/z/hostx" }, platform),
      "/z/hostx",
    );
  }
});

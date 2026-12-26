import assert from "node:assert/strict";
import { test } from "node:test";
import { childEnv } from "./env.ts";

test("child_env_drops_run_as_node", () => {
  const env = childEnv({ ELECTRON_RUN_AS_NODE: "1", PATH: "/bin" });
  assert.equal("ELECTRON_RUN_AS_NODE" in env, false);
});

test("child_env_keeps_everything_else", () => {
  const given = { PATH: "/bin", HOME: "/home/x", SSH_AUTH_SOCK: "/tmp/agent", ELECTRON_RUN_AS_NODE: "1" };
  assert.deepEqual(childEnv(given), { PATH: "/bin", HOME: "/home/x", SSH_AUTH_SOCK: "/tmp/agent" });
  assert.equal(given.ELECTRON_RUN_AS_NODE, "1"); // a copy: the given one is untouched
});

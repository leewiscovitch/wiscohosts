import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { listFileChoices } from "./editlist.ts";

test("edit_list_offers_every_file_of_the_list", () => {
  const dir = join("/x", "hostx");
  const a = join(dir, "hosts.d", "a.toml");
  const main = join(dir, "hosts.toml");
  assert.deepEqual(listFileChoices(dir, [main, a]), [main, a]);
  assert.deepEqual(listFileChoices(dir, [a]), [main, a], "hosts.toml first even when absent");
  assert.deepEqual(listFileChoices(dir, []), [main]);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { endsQuietly } from "./cancel.ts";

test("a_cancelled_copy_ends_without_an_error", () => {
  assert.equal(endsQuietly({ create: true }, false), true, "a copy into a new file");
  assert.equal(endsQuietly({ create: true }, true), false, "an overwriting copy keeps the error");
  assert.equal(endsQuietly({ create: false }, true), false, "a save keeps the editor unsaved");
});

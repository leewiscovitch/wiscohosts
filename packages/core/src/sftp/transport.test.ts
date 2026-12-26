import assert from "node:assert/strict";
import { test } from "node:test";
import { childEnv } from "../env.ts";
import { spawnTransport } from "./transport.ts";

const env = childEnv(process.env);

const node = (code: string) => ({ argv: [process.execPath, "-e", code] });

test("transport_carries_bytes_both_ways_and_reports_the_end", async () => {
  const t = spawnTransport(node("process.stdin.pipe(process.stdout); process.stderr.write('note\\n')"), env);
  const got: Buffer[] = [];
  t.output.on("data", (d: Buffer) => got.push(d));
  t.input.write(Buffer.from([0, 1, 2, 255]));
  t.input.end();
  const e = await t.ended;
  assert.deepEqual(Buffer.concat(got), Buffer.from([0, 1, 2, 255]));
  assert.equal(e.code, 0);
  assert.equal(e.stderr, "note\n");
});

test("transport_gives_the_child_exactly_the_environment_given", async () => {
  const t = spawnTransport(node("process.stdout.write(String(process.env.HOSTX_T) + ',' + ('ELECTRON_RUN_AS_NODE' in process.env))"), { ...env, HOSTX_T: "x" });
  const got: Buffer[] = [];
  t.output.on("data", (d: Buffer) => got.push(d));
  await t.ended;
  assert.equal(Buffer.concat(got).toString(), "x,false");
});

test("transport_kill_ends_it", async () => {
  const t = spawnTransport(node("setInterval(() => {}, 1000)"), env);
  t.kill();
  const e = await t.ended;
  assert.notEqual(e.code, 0);
});

test("a_missing_program_ends_with_its_error", async () => {
  const t = spawnTransport({ argv: ["hostx-no-such-program"] }, env);
  const e = await t.ended;
  assert.equal(e.code, null);
  assert.match(e.stderr, /hostx-no-such-program: .*ENOENT/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { SftpError, type Host, type SftpClient } from "../../../core/src/index.ts";
import { Sessions } from "./sessions.ts";

function host(name: string): Host {
  return { name, group: "g", via: "direct", source: "x", credentials: [] };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A client stand-in: `drop()` ends it as a lost connection would; `close()` is counted.
interface Fake {
  client: SftpClient;
  closes: number;
  drop(): void;
  n: number;
}
function opener(delayMs = 5) {
  const made: Fake[] = [];
  const open = async (): Promise<SftpClient> => {
    await wait(delayMs);
    let end!: () => void;
    const closed = new Promise<void>((r) => (end = r));
    const f: Fake = {
      n: made.length + 1,
      closes: 0,
      drop: () => end(),
      client: undefined as unknown as SftpClient,
    };
    f.client = { closed, close: () => { f.closes++; end(); }, n: f.n } as unknown as SftpClient;
    made.push(f);
    return f.client;
  };
  return { open, made };
}
const lost = () => new SftpError("connection-lost", "sftp: x: the connection ended");

test("concurrent_first_calls_share_one_connection", async () => {
  const o = opener(20);
  const s = new Sessions({ open: o.open, idleMs: 60_000 });
  const h = host("web-1");
  const got = await Promise.all(Array.from({ length: 6 }, () => s.get(h)));
  assert.equal(o.made.length, 1);
  assert.ok(got.every((c) => c === got[0]));
  s.closeAll();
});

test("a_failed_opening_is_not_kept", async () => {
  let calls = 0;
  const s = new Sessions({ open: async () => { calls++; throw new Error("no"); }, idleMs: 60_000 });
  await assert.rejects(s.get(host("web-1")));
  await assert.rejects(s.get(host("web-1")));
  assert.equal(calls, 2);
});

test("next_call_after_a_drop_reconnects_once", async () => {
  const o = opener();
  const s = new Sessions({ open: o.open, idleMs: 60_000 });
  const h = host("web-1");
  const first = await s.get(h);
  o.made[0]!.drop();
  await first.closed;
  const again = await Promise.all([s.get(h), s.get(h), s.get(h)]);
  assert.equal(o.made.length, 2);
  assert.ok(again.every((c) => c === again[0] && c !== first));

  // A read that meets the drop is tried once more on a new connection.
  let tries = 0;
  const r = await s.run(h, "read", async (c) => {
    tries++;
    if (c === again[0]) {
      o.made[1]!.drop();
      throw lost();
    }
    return "ok";
  });
  assert.equal(r, "ok");
  assert.equal(tries, 2);
  assert.equal(o.made.length, 3);

  // Only once: a second loss is the caller's.
  await assert.rejects(
    s.run(h, "read", async () => {
      o.made.at(-1)!.drop();
      throw lost();
    }),
    (e: unknown) => e instanceof SftpError && e.kind === "connection-lost",
  );
  s.closeAll();
});

test("a_write_is_not_tried_again", async () => {
  const o = opener();
  const s = new Sessions({ open: o.open, idleMs: 60_000 });
  const h = host("web-1");
  let tries = 0;
  await assert.rejects(
    s.run(h, "write", async () => {
      tries++;
      o.made[0]!.drop();
      throw lost();
    }),
    (e: unknown) => e instanceof SftpError && e.kind === "connection-lost",
  );
  assert.equal(tries, 1);
  assert.equal(o.made.length, 1);
  await s.get(h);
  assert.equal(o.made.length, 2, "the next call connects again");
  s.closeAll();
});

test("idle_connection_is_closed", async () => {
  const o = opener(1);
  const s = new Sessions({ open: o.open, idleMs: 40 });
  const h = host("web-1");
  // in use for longer than idleMs: not closed while busy
  await s.run(h, "read", () => wait(80));
  assert.equal(o.made[0]!.closes, 0);
  await wait(150);
  assert.equal(o.made[0]!.closes, 1);
  await s.get(h);
  assert.equal(o.made.length, 2);
  s.closeAll();
  assert.equal(o.made[1]!.closes, 1);
});

test("close_ends_one_host", async () => {
  const o = opener(1);
  const s = new Sessions({ open: o.open, idleMs: 60_000 });
  await s.get(host("web-1"));
  await s.get(host("web-2"));
  s.close("web-1");
  assert.deepEqual(o.made.map((f) => f.closes), [1, 0]);
  s.closeAll();
  assert.deepEqual(o.made.map((f) => f.closes), [1, 1]);
});

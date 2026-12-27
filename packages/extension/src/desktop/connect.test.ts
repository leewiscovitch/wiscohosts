import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import {
  encodeRequest,
  keepFingerprint,
  keptFingerprint,
  openPort,
  startProxy,
  type Credential,
  type Host,
  type ProxyEnd,
  type ProxyOptions,
  type RdpProxy,
} from "../../../core/src/index.ts";
import { Desktop, type DesktopDeps, type DesktopEvent } from "./connect.ts";
import type { ToPage } from "./protocol.ts";

const HOST: Host = { name: "web-1", group: "web", via: "direct", source: "hosts.toml", address: "web-1.example", credentials: ["admin"], rdp: { port: 3389, size: "fit" } };
const CRED: Credential = { name: "admin", user: "admin", store: "keychain", source: "hosts.toml" };
const SECRET = "Stored-Secret-1";
const WRONG = "LogonFailure: [CredSSP] CredSSP: InvalidToken: CredSSP server returned an error status; status is STATUS_LOGON_FAILURE [0xc000006d]";
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

interface FakeProxy extends RdpProxy {
  closed: number;
  end(e: ProxyEnd): void;
  opts: ProxyOptions;
}

function rig(over: Partial<DesktopDeps> = {}, host: Host = HOST) {
  const posted: ToPage[] = [];
  const events: DesktopEvent[] = [];
  const logs: string[] = [];
  const proxies: FakeProxy[] = [];
  const asked: string[] = [];
  let answers: (string | undefined)[] = [];
  const deps: DesktopDeps = {
    startProxy: async (opts) => {
      let resolve!: (e: ProxyEnd) => void;
      const ended = new Promise<ProxyEnd>((r) => (resolve = r));
      const p: FakeProxy = {
        port: 40000 + proxies.length,
        token: "ab".repeat(32),
        ended,
        closed: 0,
        opts,
        close() {
          p.closed += 1;
          resolve({ kind: "closed", by: "client" });
        },
        end: (e) => resolve(e),
      };
      proxies.push(p);
      return p;
    },
    openPort: () => Promise.reject(new Error("no way in in this test")),
    secret: async () => SECRET,
    ask: async (q) => {
      asked.push(q);
      return answers.shift();
    },
    post: (m) => posted.push(m),
    on: (e) => events.push(e),
    log: (l) => logs.push(l),
    dir: mkdtempSync(join(tmpdir(), "hostx-desktop-")),
    keyMode: () => "scancode",
    settleMs: 5,
    ...over,
  };
  const d = new Desktop(host, CRED, deps);
  return { d, deps, posted, events, logs, proxies, asked, answer: (a: (string | undefined)[]) => (answers = a) };
}

const connects = (posted: ToPage[]) => posted.filter((m): m is Extract<ToPage, { type: "connect" }> => m.type === "connect");

test("connect_waits_for_the_page_then_sends_one_connect", async () => {
  const r = rig();
  await r.d.connect();
  assert.equal(connects(r.posted).length, 0); // the page isn't ready
  r.d.onPage({ type: "ready" });
  await tick();
  const [c] = connects(r.posted);
  assert.ok(c);
  assert.equal(c.proxy, "ws://127.0.0.1:40000");
  assert.equal(c.token, "ab".repeat(32));
  assert.equal(c.user, "admin");
  assert.equal(c.domain, "");
  assert.equal(c.password, SECRET);
});

test("a_failed_password_is_not_sent_again", async () => {
  const r = rig();
  r.d.onPage({ type: "ready" });
  await r.d.connect();
  r.d.onPage({ type: "state", state: "failed", detail: WRONG });
  await tick(30);
  const failed = r.events.find((e) => e.type === "failed");
  assert.ok(failed && failed.type === "failed");
  assert.equal(failed.cause.kind, "password");
  assert.equal(r.proxies[0]!.closed, 1);
  // Again: the store still gives the same password, so it is not sent; the person is asked instead.
  r.answer([undefined]);
  await r.d.connect();
  assert.equal(connects(r.posted).length, 1);
  assert.equal(r.asked.length, 1);
  assert.ok(r.events.some((e) => e.type === "cancelled"));
  // A new one typed is sent, and once it works the tab may offer to store it.
  r.answer(["Typed-Secret-2"]);
  await r.d.connect();
  assert.equal(connects(r.posted).length, 2);
  assert.equal(connects(r.posted)[1]!.password, "Typed-Secret-2");
  r.d.onPage({ type: "state", state: "connected" });
  const up = r.events.find((e) => e.type === "connected");
  assert.ok(up && up.type === "connected" && up.typed === true);
  // The typed one is what the tab stores; the Desktop hands it over once and holds no copy after.
  assert.equal(r.d.takeTyped(), "Typed-Secret-2");
  assert.equal(r.d.takeTyped(), undefined);
});

test("changed_certificate_shows_both_and_sends_nothing", async () => {
  const r = rig();
  keepFingerprint(r.deps.dir, "web-1", "a".repeat(64));
  r.d.onPage({ type: "ready" });
  await r.d.connect();
  assert.equal(r.proxies[0]!.opts.kept, "a".repeat(64));
  r.proxies[0]!.end({ kind: "failed", stage: "fingerprint", cause: "the server's certificate changed", seen: "b".repeat(64), kept: "a".repeat(64) });
  r.d.onPage({ type: "state", state: "failed", detail: "RDCleanPath [error 16384]: received an RDCleanPath error: implementation-specific error (code 16384)" });
  await tick(30);
  const f = r.events.find((e) => e.type === "failed");
  assert.ok(f && f.type === "failed");
  assert.equal(f.cause.kind, "certificate");
  assert.equal(f.seen, "b".repeat(64));
  assert.equal(f.kept, "a".repeat(64));
  // Not trusted by itself: the kept one stays, and the next connect would hold the new one against it.
  assert.equal(keptFingerprint(r.deps.dir, "web-1"), "a".repeat(64));
  // Trusting it keeps the new one and connects again.
  await r.d.trust("b".repeat(64));
  assert.equal(keptFingerprint(r.deps.dir, "web-1"), "b".repeat(64));
  assert.equal(connects(r.posted).length, 2);
});

test("the_first_fingerprint_is_kept_and_logged", async () => {
  const r = rig();
  r.d.onPage({ type: "ready" });
  await r.d.connect();
  assert.equal(r.proxies[0]!.opts.kept, undefined);
  r.proxies[0]!.opts.keep("c".repeat(64));
  assert.equal(keptFingerprint(r.deps.dir, "web-1"), "c".repeat(64));
  assert.ok(r.logs.some((l) => l.includes(`sha256:${"c".repeat(64)}`) && l.includes("web-1")));
});

test("the_page_ending_closes_the_proxy", async () => {
  const r = rig();
  r.d.onPage({ type: "ready" });
  await r.d.connect();
  r.d.onPage({ type: "state", state: "connected" });
  r.d.onPage({ type: "state", state: "ended", detail: "user initiated disconnect" });
  await tick(30);
  assert.equal(r.proxies[0]!.closed, 1);
  const e = r.events.find((x) => x.type === "ended");
  assert.ok(e && e.type === "ended" && e.cause.kind === "disconnected");
});

test("close_twice_is_quiet", async () => {
  const r = rig();
  r.d.onPage({ type: "ready" });
  await r.d.connect();
  r.d.close();
  r.d.close();
  assert.equal(r.proxies[0]!.closed, 1);
  // after close nothing starts again
  await r.d.connect();
  assert.equal(r.proxies.length, 1);
});

test("the_password_is_in_no_log_line", async () => {
  const r = rig();
  r.d.onPage({ type: "ready" });
  await r.d.connect();
  r.d.onPage({ type: "state", state: "failed", detail: WRONG });
  await tick(30);
  r.answer(["Typed-Secret-2"]);
  await r.d.connect();
  r.d.onPage({ type: "state", state: "connected" });
  r.proxies[1]!.opts.keep("d".repeat(64));
  r.d.close();
  const all = [...r.logs, ...r.events.map((e) => JSON.stringify(e)), ...r.asked].join("\n");
  assert.ok(r.logs.length >= 3, "the log has lines to search");
  assert.doesNotMatch(all, /Stored-Secret-1|Typed-Secret-2/);
});

test("a_store_that_fails_says_so_and_sends_nothing", async () => {
  const r = rig({ secret: () => Promise.reject(new Error("cred: read the password of 'admin': none stored (hostx cred set admin)")) });
  r.d.onPage({ type: "ready" });
  r.answer([undefined]);
  await r.d.connect();
  assert.equal(connects(r.posted).length, 0);
  assert.equal(r.proxies.length, 0);
  const f = r.events.find((e) => e.type === "failed");
  assert.ok(f && f.type === "failed");
  assert.match(f.cause.cause, /none stored/);
});

test("the_clipboard_goes_both_ways", async () => {
  const r = rig();
  r.d.onPage({ type: "ready" });
  r.d.sendClipboard("from vs code");
  assert.deepEqual(r.posted.at(-1), { type: "clipboard", text: "from vs code" });
  r.d.onPage({ type: "clipboard", text: "from the desktop" });
  assert.deepEqual(r.events.at(-1), { type: "clipboard", text: "from the desktop" });
});

// The real proxy and a real way in (a command that echoes, so the X.224 exchange passes and TLS waits): closing
// the desktop ends the listener, the connection and the command's whole process group.
test("closing_the_tab_ends_the_proxy_and_its_children", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "hostx-desktop-"));
  const pidFile = join(dir, "pid");
  let proxy: RdpProxy | undefined;
  // a relay whose command writes its shell's pid and takes what comes, answering nothing (the shell is the group's
  // leader): the proxy waits for the X.224 answer, so only the tab's close can end it
  const host: Host = { ...HOST, via: "relay", relay: `sh -c 'echo $$ > ${pidFile}; exec cat > /dev/null' {host} {port}` };
  const r = rig({ startProxy: async (opts) => (proxy = await startProxy(opts)), openPort: (conn, d) => openPort(conn, d), dir }, host);
  r.d.onPage({ type: "ready" });
  await r.d.connect();
  const c = connects(r.posted)[0]!;
  const ws = new WebSocket(c.proxy);
  await new Promise((res, rej) => (ws.once("open", res), ws.once("error", rej)));
  const x224 = Buffer.from([3, 0, 0, 11, 6, 0xe0, 0, 0, 0, 0, 0]);
  ws.send(encodeRequest({ destination: "x", proxyAuth: c.token, x224 }));
  // the file is there before the shell has written its line into it
  for (let i = 0; i < 100 && !(existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n")); i++) await tick(20);
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  assert.ok(pid > 0);
  assert.doesNotThrow(() => process.kill(pid, 0));
  r.d.close();
  const end = await proxy!.ended;
  assert.equal(end.kind, "closed");
  await tick(300);
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  await assert.rejects(new Promise((res, rej) => {
    const again = new WebSocket(c.proxy);
    again.once("open", res);
    again.once("error", rej);
  }));
  ws.terminate();
});

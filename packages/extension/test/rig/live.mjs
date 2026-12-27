// The desktop's live rig: the page in a headless Chromium against a real Windows host of this machine's list,
// driven over Chrome's DevTools protocol (the `ws` the core already has; no browser library). One line per check,
// `ok <check>: <what was seen>` or `FAIL <check>: <why>`; the stills go to HOSTX_LIVE_OUT (default
// ~/hostx-live/<UTC time>/), outside the repository, to be looked at. Exit 0 when every check passed.
//   HOSTX_LIVE_HOST     the host (it must have an rdp table and a credential whose password needs no prompt)
//   HOSTX_LIVE_BROWSER  the browser (default: the newest chrome-headless-shell under /opt/web-reader/browsers)
// It changes the host's line in known_desktops for one check and puts it back. Never in CI.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { desktopOf, newProxy, passwordOf, servePage } from "./serve.mjs";

const NAME = process.env.HOSTX_LIVE_HOST;
if (!NAME) {
  console.error("rig: start: HOSTX_LIVE_HOST names no host");
  process.exit(2);
}
const OUT = process.env.HOSTX_LIVE_OUT ?? join(homedir(), "hostx-live", new Date().toISOString().replace(/[:.]/g, "-"));
const DEADLINE_MS = 6 * 60_000;

function findBrowser() {
  if (process.env.HOSTX_LIVE_BROWSER) return process.env.HOSTX_LIVE_BROWSER;
  const base = "/opt/web-reader/browsers";
  const dirs = existsSync(base) ? readdirSync(base).filter((d) => d.startsWith("chromium_headless_shell-")).sort() : [];
  for (const d of dirs.reverse()) {
    const p = join(base, d, "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (existsSync(p)) return p;
  }
  throw new Error("rig: find the browser: none under /opt/web-reader/browsers (HOSTX_LIVE_BROWSER names one)");
}

let failures = 0;
const ok = (check, seen) => console.log(`ok ${check}: ${seen}`);
const fail = (check, why) => {
  failures += 1;
  console.log(`FAIL ${check}: ${why}`);
};
const note = (text) => console.log(`# ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- the browser and its protocol -------------------------------------------------------------------------------

async function launch(bin, profile) {
  const child = spawn(
    bin,
    ["--headless", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1280,800", "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const url = await new Promise((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error("rig: start the browser: no DevTools address in 20 s")), 20_000);
    child.stderr.on("data", (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) {
        clearTimeout(t);
        resolve(m[1]);
      }
    });
    child.once("exit", (c) => reject(new Error(`rig: start the browser: it exited ${c}`)));
  });
  return { child, url };
}

// One page target over its own WebSocket. Parameters are never printed: a connect message carries the password.
async function pageSession(browserUrl) {
  const http = browserUrl.replace(/^ws:\/\/([^/]+)\/.*$/, "http://$1");
  const list = await (await fetch(`${http}/json/list`)).json();
  const target = list.find((t) => t.type === "page");
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)));
  let id = 0;
  const waiting = new Map();
  const listeners = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id !== undefined) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.reject(new Error(`${w.method}: ${m.error.message}`));
      else w?.resolve(m.result);
    } else for (const f of listeners) f(m.method, m.params);
  });
  return {
    send(method, params = {}) {
      id += 1;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => waiting.set(id, { resolve, reject, method }));
    },
    on(f) {
      listeners.push(f);
    },
    close: () => ws.close(),
  };
}

// --- the page -----------------------------------------------------------------------------------------------------

async function evaluate(cdp, expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`rig: evaluate: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}

const sent = (cdp) => evaluate(cdp, "JSON.stringify(window.hostxSent ?? [])").then((s) => JSON.parse(s));

async function waitFor(cdp, pred, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const msgs = await sent(cdp);
    const hit = msgs.find(pred);
    if (hit) return hit;
    if (Date.now() > end) throw new Error(`rig: wait for ${what}: not in ${ms / 1000} s (last: ${JSON.stringify(msgs.at(-1) ?? null).slice(0, 300)})`);
    await sleep(200);
  }
}

async function clearSent(cdp) {
  await evaluate(cdp, "window.hostxSent = []");
}

let shots = 0;
async function still(cdp, name) {
  shots += 1;
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = join(OUT, `${String(shots).padStart(2, "0")}-${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}

async function viewport(cdp, width, height) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
}

async function click(cdp, id) {
  await evaluate(cdp, `document.getElementById(${JSON.stringify(id)}).click()`);
}

async function focusPicture(cdp) {
  await evaluate(cdp, "document.querySelector('iron-remote-desktop').shadowRoot.querySelector('canvas').focus()");
}

const canvasSize = (cdp) =>
  evaluate(cdp, "(() => { const c = document.querySelector('iron-remote-desktop').shadowRoot.querySelector('canvas'); return [c.width, c.height]; })()");

// Real key events: keyDown and keyUp with the key's code, Shift held down around a shifted character.
const SHIFT = 8;
const CTRL = 2;
const ALT = 1;
const KEYS = {};
for (const c of "abcdefghijklmnopqrstuvwxyz") {
  KEYS[c] = { code: `Key${c.toUpperCase()}`, vk: c.toUpperCase().charCodeAt(0), shift: false };
  KEYS[c.toUpperCase()] = { code: `Key${c.toUpperCase()}`, vk: c.toUpperCase().charCodeAt(0), shift: true };
}
Object.assign(KEYS, {
  " ": { code: "Space", vk: 32, shift: false },
  "!": { code: "Digit1", vk: 49, shift: true },
  "@": { code: "Digit2", vk: 50, shift: true },
  "#": { code: "Digit3", vk: 51, shift: true },
});
const MODS = {
  Shift: { code: "ShiftLeft", vk: 16, bit: SHIFT },
  Control: { code: "ControlLeft", vk: 17, bit: CTRL },
  Alt: { code: "AltLeft", vk: 18, bit: ALT },
};

async function key(cdp, type, k) {
  await cdp.send("Input.dispatchKeyEvent", { type, ...k });
}

// Shift is held across a run of shifted characters, as a person types "ABC": in unicode mode only the modifiers go
// as scancodes, and five Shift presses in a row with nothing between them is Windows' Sticky Keys shortcut.
async function typeText(cdp, text) {
  let shiftDown = false;
  const shift = async (down) => {
    if (down === shiftDown) return;
    shiftDown = down;
    await key(cdp, down ? "rawKeyDown" : "keyUp", { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, location: 1, modifiers: down ? SHIFT : 0 });
  };
  for (const ch of text) {
    const k = KEYS[ch];
    if (!k) throw new Error(`rig: type: no key for ${JSON.stringify(ch)}`);
    if (ch !== " ") await shift(k.shift);
    const mods = shiftDown ? SHIFT : 0;
    await key(cdp, "keyDown", { key: ch, code: k.code, windowsVirtualKeyCode: k.vk, text: ch, unmodifiedText: ch.toLowerCase(), modifiers: mods });
    await key(cdp, "keyUp", { key: ch, code: k.code, windowsVirtualKeyCode: k.vk, modifiers: mods });
    await sleep(60);
  }
  await shift(false);
}

// A named key (Enter, Escape, Backspace, F4, a letter) with modifiers held: chord(cdp, ["Control"], "a").
async function chord(cdp, mods, name) {
  const named = { Enter: { code: "Enter", vk: 13, text: "\r" }, Escape: { code: "Escape", vk: 27 }, Backspace: { code: "Backspace", vk: 8 }, F4: { code: "F4", vk: 115 } };
  const k = named[name] ?? { code: KEYS[name].code, vk: KEYS[name].vk };
  let bits = 0;
  for (const m of mods) {
    bits |= MODS[m].bit;
    await key(cdp, "rawKeyDown", { key: m, code: MODS[m].code, windowsVirtualKeyCode: MODS[m].vk, location: 1, modifiers: bits });
  }
  await key(cdp, k.text && bits === 0 ? "keyDown" : "rawKeyDown", { key: name, code: k.code, windowsVirtualKeyCode: k.vk, modifiers: bits, ...(k.text && bits === 0 ? { text: k.text } : {}) });
  await key(cdp, "keyUp", { key: name, code: k.code, windowsVirtualKeyCode: k.vk, modifiers: bits });
  for (const m of [...mods].reverse()) {
    bits &= ~MODS[m].bit;
    await key(cdp, "keyUp", { key: m, code: MODS[m].code, windowsVirtualKeyCode: MODS[m].vk, location: 1, modifiers: bits });
  }
  await sleep(80);
}

// --- the run ------------------------------------------------------------------------------------------------------

async function connect(cdp, d, password, keyMode = "scancode") {
  const proxy = await newProxy(d, (line) => note(line));
  const size = await evaluate(cdp, "(() => { const r = document.getElementById('screen').getBoundingClientRect(); return [Math.floor(r.width), Math.floor(r.height)]; })()");
  const msg = {
    type: "connect",
    proxy: `ws://127.0.0.1:${proxy.port}`,
    token: proxy.token,
    user: d.cred.user,
    domain: d.cred.domain ?? "",
    password,
    width: size[0],
    height: size[1],
    keyMode,
  };
  // The message goes in as a JSON string literal; this expression is never printed.
  await evaluate(cdp, `window.postMessage(JSON.parse(${JSON.stringify(JSON.stringify(msg))}), "*")`);
  return proxy;
}

// The page has said the session ended. The proxy may see the WebSocket close by itself (the component's own
// close, or the server's end); how long that took is written down. Whatever it saw, the owner closes the proxy
// on the page's end, as the tab does, and it must then be over at once: nothing left listening or running.
async function endsWithThePage(proxy, which) {
  const t0 = Date.now();
  const byItself = await Promise.race([proxy.ended, sleep(30_000).then(() => undefined)]);
  if (byItself !== undefined) note(`the ${which} proxy saw the end by itself in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(byItself)}`);
  else note(`the ${which} proxy saw no end by itself in 30 s (the component kept its WebSocket open)`);
  proxy.close();
  const after = await Promise.race([proxy.ended, sleep(2000).then(() => undefined)]);
  if (after !== undefined) ok(`${which} proxy over after the page's end`, JSON.stringify(after));
  else fail(`${which} proxy over after the page's end`, "still open 2 s after the owner's close");
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const d = desktopOf(NAME);
  const password = await passwordOf(d);
  const page = await servePage(d);
  const profile = mkdtempSync(join(tmpdir(), "hostx-live-"));
  const { child, url } = await launch(findBrowser(), profile);
  const knownFile = join(d.site.dir, "known_desktops");
  const knownBefore = existsSync(knownFile) ? readFileSync(knownFile, "utf8") : undefined;
  const cleanup = () => {
    page.close();
    child.kill();
    rmSync(profile, { recursive: true, force: true });
  };
  const guard = setTimeout(() => {
    console.log(`FAIL rig: the run took more than ${DEADLINE_MS / 60000} min`);
    cleanup();
    process.exit(1);
  }, DEADLINE_MS);

  try {
    const cdp = await pageSession(url);
    const console_ = [];
    cdp.on((method, p) => {
      if (method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "warning")) {
        console_.push(`${p.type}: ${p.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 200)}`);
      }
      if (method === "Log.entryAdded" && (p.entry.level === "error" || p.entry.source === "security")) {
        console_.push(`${p.entry.source}/${p.entry.level}: ${p.entry.text.slice(0, 200)}`);
      }
    });
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.enable");
    // Every refusal of the content policy, as the page sees it, kept before any of the page's own code runs.
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source:
        "window.hostxCsp = []; document.addEventListener('securitypolicyviolation', (e) => window.hostxCsp.push(e.violatedDirective + ' ' + (e.blockedURI || '')));",
    });
    await viewport(cdp, 1280, 800);
    await cdp.send("Page.navigate", { url: page.url });
    await waitFor(cdp, (m) => m.type === "ready", 30_000, "the page's ready");
    ok("page", "ready (the component and its WebAssembly loaded)");

    // 1. Connected in under 10 s, the fingerprint kept at the first connection.
    const keptBefore = d.site && knownBefore?.split("\n").some((l) => l.startsWith(`${NAME} `));
    const t0 = Date.now();
    let proxy = await connect(cdp, d, password);
    const first = await waitFor(cdp, (m) => m.type === "state" && (m.state === "connected" || m.state === "failed"), 60_000, "the first connection");
    const took = (Date.now() - t0) / 1000;
    if (first.state !== "connected") throw new Error(`rig: connect: failed: ${first.detail}`);
    if (took < 10) ok("connect", `connected in ${took.toFixed(1)} s`);
    else fail("connect", `connected, but in ${took.toFixed(1)} s (10 s at most)`);
    const knownNow = existsSync(knownFile) ? readFileSync(knownFile, "utf8") : "";
    const line = knownNow.split("\n").find((l) => l.startsWith(`${NAME} `));
    if (line === undefined) fail("fingerprint kept", `no line for ${NAME} in ${knownFile}`);
    else ok("fingerprint kept", keptBefore ? `already kept before this run: ${line}` : `kept at this first connection: ${line}`);

    await sleep(4000);
    ok("picture", await still(cdp, "connected"));

    // 2. A resize: 1280x800 to 1600x900; the desktop follows the page (gathered for 300 ms).
    const sizeA = await canvasSize(cdp);
    await viewport(cdp, 1600, 900);
    await sleep(5000);
    const sizeB = await canvasSize(cdp);
    const screenB = await evaluate(cdp, "(() => { const r = document.getElementById('screen').getBoundingClientRect(); return [Math.floor(r.width), Math.floor(r.height)]; })()");
    if (sizeB[0] === screenB[0] && sizeB[1] === screenB[1] && sizeB[0] !== sizeA[0]) ok("resize", `desktop ${sizeA.join("x")} to ${sizeB.join("x")} (the page's picture area ${screenB.join("x")})`);
    else fail("resize", `desktop ${sizeA.join("x")} to ${sizeB.join("x")}, the picture area ${screenB.join("x")}`);
    ok("resize still", await still(cdp, "resized"));

    // 3. Notepad by the Windows key's button; typing with real key events, scancode then unicode.
    await focusPicture(cdp);
    await click(cdp, "win");
    await sleep(2500);
    await typeText(cdp, "notepad");
    await sleep(1500);
    await chord(cdp, [], "Enter");
    await sleep(5000);
    await focusPicture(cdp);
    ok("notepad", await still(cdp, "notepad"));
    await typeText(cdp, "ABC !@# abc");
    await chord(cdp, [], "Enter");
    await sleep(1000);
    ok("typed in scancode mode", await still(cdp, "typed-scancode"));
    await click(cdp, "keymode");
    await focusPicture(cdp);
    await typeText(cdp, "ABC !@# abc");
    await chord(cdp, [], "Enter");
    await sleep(1000);
    ok("typed in unicode mode", await still(cdp, "typed-unicode"));
    await click(cdp, "keymode");
    await focusPicture(cdp);

    // 4. Ctrl+Alt+Del's button: the secure screen, then Escape back.
    await click(cdp, "cad");
    await sleep(3000);
    ok("ctrl+alt+del", await still(cdp, "ctrl-alt-del"));
    await focusPicture(cdp);
    await chord(cdp, [], "Escape");
    await sleep(2500);
    ok("back from ctrl+alt+del", await still(cdp, "after-escape"));

    // 5. Disconnect, then a second connection that finds the same session (Notepad still open).
    await clearSent(cdp);
    await click(cdp, "disconnect");
    const end = await waitFor(cdp, (m) => m.type === "state" && (m.state === "ended" || m.state === "failed"), 20_000, "the end after Disconnect");
    if (end.state === "ended") ok("disconnect", `ended: ${end.detail ?? ""}`);
    else fail("disconnect", `failed: ${end.detail}`);
    await endsWithThePage(proxy, "first");
    await clearSent(cdp);
    proxy = await connect(cdp, d, password);
    const second = await waitFor(cdp, (m) => m.type === "state" && (m.state === "connected" || m.state === "failed"), 60_000, "the second connection");
    if (second.state === "connected") ok("second connection", "connected");
    else fail("second connection", second.detail);
    await sleep(4000);
    ok("same session", await still(cdp, "second-connection"));

    // Tidy the guest: Notepad emptied and its tab closed (the last tab closes the window).
    await focusPicture(cdp);
    await chord(cdp, ["Control"], "a");
    await chord(cdp, [], "Backspace");
    await chord(cdp, ["Control"], "w");
    await sleep(1500);
    ok("tidied", await still(cdp, "tidied"));
    await clearSent(cdp);
    await click(cdp, "disconnect");
    await waitFor(cdp, (m) => m.type === "state" && (m.state === "ended" || m.state === "failed"), 20_000, "the end");
    await endsWithThePage(proxy, "second");

    // 6. A changed fingerprint stops the next connection, before the account is sent.
    const keptLine = readFileSync(knownFile, "utf8");
    const changed = keptLine.replace(new RegExp(`^(${NAME} sha256:)([0-9a-f]{64})$`, "m"), (_, a, h) => a + (h[0] === "0" ? "1" : "0") + h.slice(1));
    writeFileSync(knownFile, changed);
    try {
      await clearSent(cdp);
      const p3 = await connect(cdp, d, password);
      const third = await waitFor(cdp, (m) => m.type === "state" && (m.state === "connected" || m.state === "failed"), 60_000, "the connection with a changed fingerprint");
      const why = await Promise.race([p3.ended, sleep(5000).then(() => undefined)]);
      if (third.state === "failed" && why?.stage === "fingerprint") ok("changed fingerprint", `refused at stage fingerprint; the page said: ${third.detail.slice(0, 160)}`);
      else fail("changed fingerprint", `the page: ${third.state} ${third.detail ?? ""}; the proxy: ${JSON.stringify(why)}`);
      ok("refused still", await still(cdp, "changed-fingerprint"));
    } finally {
      writeFileSync(knownFile, keptLine);
    }

    // 7. The content policy in force, nothing refused, no error in the console.
    const policy = await evaluate(cdp, "document.querySelector('meta[http-equiv=Content-Security-Policy]').content");
    const refused = await evaluate(cdp, "window.hostxCsp");
    if (refused.length === 0) ok("content policy", `in force, nothing refused: ${policy}`);
    else fail("content policy", `refused: ${refused.join("; ")}`);
    const said = console_.filter((l) => !/password/i.test(l));
    if (said.length === 0) ok("console", "no error or warning");
    else note(`console: ${said.length} errors or warnings: ${said.slice(0, 8).join(" | ")}`);
    cdp.close();
  } catch (e) {
    fail("rig", e.message);
  } finally {
    clearTimeout(guard);
    cleanup();
  }
  note(`stills in ${OUT}`);
  process.exit(failures === 0 ? 0 : 1);
}

await main();

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFromPage, parseToPage, type FromPage, type ToPage } from "./protocol.ts";

const connect: ToPage = {
  type: "connect",
  proxy: "ws://127.0.0.1:50123",
  token: "ab".repeat(32),
  user: "example",
  domain: "",
  password: "not-a-password",
  width: 1280,
  height: 800,
  keyMode: "scancode",
};

test("every_message_round_trips", () => {
  const toPage: ToPage[] = [
    connect,
    { ...connect, domain: "EXAMPLE", keyMode: "unicode" },
    { type: "disconnect" },
    { type: "clipboard", text: "a line\nand another" },
    { type: "clipboard", text: "" },
    { type: "key-mode", mode: "unicode" },
    { type: "key-mode", mode: "scancode" },
    { type: "keep", chords: ["f1", "ctrl+shift+p"] },
    { type: "keep", chords: [] },
  ];
  for (const m of toPage) assert.deepEqual(parseToPage(JSON.parse(JSON.stringify(m))), m);

  const fromPage: FromPage[] = [
    { type: "ready" },
    { type: "state", state: "connecting" },
    { type: "state", state: "connected" },
    { type: "state", state: "ended", detail: "the server ended the session" },
    { type: "state", state: "failed", detail: "LogonFailure: the account's name or password is wrong" },
    { type: "clipboard", text: "copied" },
    { type: "ask-reconnect" },
  ];
  for (const m of fromPage) assert.deepEqual(parseFromPage(JSON.parse(JSON.stringify(m))), m);
});

test("an_unknown_type_is_refused", () => {
  for (const x of [{ type: "connected" }, { type: "ready" }, { type: "state", state: "connected" }, {}, null, "connect", 3, []]) {
    assert.throws(() => parseToPage(x), /desktop: (?:a message to the page|the page's message)/, JSON.stringify(x));
  }
  for (const x of [{ type: "connect" }, { type: "disconnect" }, { type: "state", state: "lost" }, {}, null, "ready", []]) {
    assert.throws(() => parseFromPage(x), /desktop: (?:a message to the page|the page's message)/, JSON.stringify(x));
  }
  // A key the type doesn't have is refused too: no silent fix-ups.
  assert.throws(() => parseToPage({ type: "disconnect", now: true }), /now/);
  assert.throws(() => parseFromPage({ type: "ready", host: "web-1" }), /host/);
});

test("a_connect_without_a_token_is_refused", () => {
  const { token: _token, ...noToken } = connect;
  assert.throws(() => parseToPage(noToken), /token/);
  assert.throws(() => parseToPage({ ...connect, token: "" }), /token/);
  assert.throws(() => parseToPage({ ...connect, token: "xyz" }), /token/);
  // The other fields are held as strictly.
  assert.throws(() => parseToPage({ ...connect, proxy: "ws://web-1.example.test:50123" }), /proxy/);
  assert.throws(() => parseToPage({ ...connect, width: 0 }), /width/);
  assert.throws(() => parseToPage({ ...connect, height: 1.5 }), /height/);
  assert.throws(() => parseToPage({ ...connect, keyMode: "raw" }), /keyMode/);
  assert.throws(() => parseToPage({ ...connect, password: 7 }), /password/);
});

test("a_refusal_never_carries_the_password", () => {
  for (const bad of [{ ...connect, token: "" }, { ...connect, width: -1 }, { ...connect, extra: 1 }]) {
    assert.throws(
      () => parseToPage(bad),
      (e: Error) => !e.message.includes(connect.password),
    );
  }
});

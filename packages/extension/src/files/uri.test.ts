import { test } from "node:test";
import assert from "node:assert/strict";
import type { Host } from "../../../core/src/index.ts";
import { HostGone, fromUri, toUri } from "./uri.ts";

function host(name: string): Host {
  return { name, group: "g", via: "direct", source: "x", credentials: [] };
}
// What VS Code hands the provider: the authority, and the path with its escapes undone.
function parsed(s: string): { authority: string; path: string } {
  const m = /^hostx:\/\/([^/]*)(\/.*)?$/.exec(s);
  assert.ok(m, s);
  return { authority: m[1]!, path: (m[2] ?? "").split("/").map(decodeURIComponent).join("/") };
}

test("uri_round_trips_odd_names", () => {
  const hosts = [host("web-1")];
  for (const path of ["/C:/Users/x/a b#1%.txt", "/home/u/naïve café/日本.txt", "/home/u/folder/", "/", "/a?b"]) {
    const s = toUri("web-1", path);
    assert.doesNotMatch(s.slice("hostx://".length), /[ #?]/, `${s}: escaped`);
    const r = fromUri(parsed(s), hosts);
    assert.equal(r.host.name, "web-1");
    assert.equal(r.path, path);
  }
  assert.equal(fromUri({ authority: "web-1", path: "" }, hosts).path, "/");
});

test("authority_matches_exactly_then_by_case_when_unique", () => {
  const hosts = [host("Web-1"), host("web-1"), host("DB-1")];
  assert.equal(fromUri({ authority: "web-1", path: "/" }, hosts).host, hosts[1]);
  assert.equal(fromUri({ authority: "Web-1", path: "/" }, hosts).host, hosts[0]);
  assert.equal(fromUri({ authority: "db-1", path: "/" }, hosts).host, hosts[2]);
  assert.throws(() => fromUri({ authority: "WEB-1", path: "/" }, hosts), HostGone, "two fit: none is guessed");
});

test("host_gone_from_the_list", () => {
  assert.throws(
    () => fromUri({ authority: "web-9", path: "/etc" }, [host("web-1")]),
    (e: unknown) => e instanceof HostGone && e.hostName === "web-9",
  );
});

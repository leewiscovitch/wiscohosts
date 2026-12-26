import { test } from "node:test";
import assert from "node:assert/strict";
import type { Host, Site } from "../../core/src/index.ts";
import { treeOf, type TreeNode } from "./model.ts";

function host(name: string, group: string, via: Host["via"] = "direct"): Host {
  return { name, group, via, source: "x", credentials: [] };
}
function site(hosts: Host[], errors = 0): Site {
  return {
    dir: "/cfg",
    list: { hosts, credentials: [], files: [], errors: Array.from({ length: errors }, () => ({ file: "f", where: "w", what: "x" })) },
    listHosts: hosts.length,
    sshHosts: 0,
    watch: [],
  };
}
const groups = (t: TreeNode[]) => t.flatMap((n) => (n.kind === "group" ? [n] : []));

test("groups_by_name_ssh_last", () => {
  const t = treeOf(site([host("a", "ssh", "ssh-config"), host("b", "web"), host("c", "data")]));
  assert.deepEqual(groups(t).map((g) => g.name), ["data", "web", "ssh"]);
});

test("hosts_by_name_within_a_group", () => {
  const t = treeOf(site([host("web-2", "web"), host("web-1", "web")]));
  assert.deepEqual(groups(t)[0]!.hosts.map((h) => h.host.name), ["web-1", "web-2"]);
});

test("list_with_errors_shows_the_error_item", () => {
  assert.deepEqual(treeOf(site([host("a", "web")], 2)), [{ kind: "errors", count: 2 }]);
});

test("no_hosts_shows_where_a_list_goes", () => {
  const t = treeOf(site([]));
  assert.equal(t.length, 1);
  assert.equal(t[0]!.kind, "empty");
  assert.match((t[0] as { hint: string }).hint, /\/cfg\/hosts\.toml/);
});

test("description_is_the_way_in", () => {
  const t = treeOf(site([host("a", "web", "ssm")]));
  assert.equal(groups(t)[0]!.hosts[0]!.description, "ssm");
  assert.equal(groups(t)[0]!.hosts[0]!.has.shell, true);
});

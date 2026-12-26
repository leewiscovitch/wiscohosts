import { hostHas, type Host, type Site } from "../../core/src/index.ts";

// The tree's nodes, worked out from the site (no vscode import: tested with node --test).

export interface HostNode {
  kind: "host";
  host: Host;
  has: ReturnType<typeof hostHas>;
  description: string; // the way in
}

export type TreeNode =
  | { kind: "group"; name: string; hosts: HostNode[] }
  | HostNode
  | { kind: "errors"; count: number } // the list has errors: the only node then
  | { kind: "empty"; hint: string }; // no host at all: where a list would go

// Groups by name, the group `ssh` (the hosts only SSH's config names) last; hosts by name in a group.
export function treeOf(site: Site): TreeNode[] {
  if (site.list.errors.length > 0) return [{ kind: "errors", count: site.list.errors.length }];
  if (site.list.hosts.length === 0) return [{ kind: "empty", hint: `Put hosts in ${site.dir}/hosts.toml (Hosts: edit the list).` }];
  const groups = new Map<string, HostNode[]>();
  for (const host of site.list.hosts) {
    const node: HostNode = { kind: "host", host, has: hostHas(host), description: host.via };
    const g = groups.get(host.group);
    if (g) g.push(node);
    else groups.set(host.group, [node]);
  }
  const rank = (name: string): number => (name === "ssh" ? 1 : 0);
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([name, hosts]) => ({ kind: "group", name, hosts: hosts.sort((x, y) => x.host.name.localeCompare(y.host.name)) }));
}

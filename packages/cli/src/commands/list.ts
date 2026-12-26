import { hostHas, type Host } from "../../../core/src/index.ts";
import { EXIT, Failure, noListLine, readSite, usage, type Io } from "../context.ts";

// What a host can be opened with; `ssh` always, `rdp` with an rdp table.
function has(host: Host): string[] {
  return hostHas(host).desktop ? ["ssh", "rdp"] : ["ssh"];
}

// `hostx list [--json] [group]`: name, group, via and what each host has.
export function list(args: string[], io: Io): number {
  let json = false;
  let group: string | undefined;
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a.startsWith("-")) throw usage(`list has no option ${a}`);
    else if (group === undefined) group = a;
    else throw usage("list takes one group at most");
  }
  const site = readSite(io);
  let hosts = site.list.hosts;
  if (group !== undefined) {
    const groups = [...new Set(hosts.map((h) => h.group))].sort();
    if (!groups.includes(group)) {
      throw new Failure("list the hosts", `no group '${group}' (the groups: ${groups.join(", ") || "none"})`);
    }
    hosts = hosts.filter((h) => h.group === group);
  }
  const none = noListLine(site);
  if (json) {
    const shown = hosts.map((h) => ({ name: h.name, group: h.group, via: h.via, has: has(h) }));
    io.out(JSON.stringify({ hosts: shown }, null, 2));
    if (none !== undefined) io.err(`hostx: ${none}`);
    return EXIT.done;
  }
  const rows = [["NAME", "GROUP", "VIA", "HAS"], ...hosts.map((h) => [h.name, h.group, h.via, has(h).join(" ")])];
  const widths = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i]!.length)));
  for (const r of rows) io.out(r.map((c, i) => (i < 3 ? c.padEnd(widths[i]! + 2) : c)).join(""));
  if (none !== undefined) io.out(none);
  return EXIT.done;
}

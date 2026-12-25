import { EXIT, noListLine, readSite, usage, type Io } from "../context.ts";

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

// `hostx check`: the list's errors (readSite prints them, exit 3), else one ok line.
export function check(args: string[], io: Io): number {
  if (args.length > 0) throw usage("check takes no arguments");
  const site = readSite(io);
  let line = `ok: ${plural(site.listHosts, "host")} in ${plural(site.list.files.length, "file")}`;
  if (site.sshHosts > 0) line += `; ${site.sshHosts} more from ~/.ssh/config`;
  io.out(line);
  const none = noListLine(site);
  if (none !== undefined) io.out(none);
  return EXIT.done;
}

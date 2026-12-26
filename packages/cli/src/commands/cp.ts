import { sshCommand } from "../../../core/src/index.ts";
import { ensureAws, findHost, fromWays, readSite, runProgram, usage, type Io, type Site } from "../context.ts";

// `hostx cp <src> <dst>`, one side `<host>:<path>`: the system's scp with the composed options.
// A side is a host's when the text before its first ":" is a name of two letters or more (one letter is a
// Windows drive); such a name that is no host is an error, never taken as a local path.
const HOST_SIDE = /^([A-Za-z0-9][A-Za-z0-9._-]+):(.*)$/s;

function side(site: Site, text: string): { host?: string; path: string } {
  const m = HOST_SIDE.exec(text);
  if (m === null) return { path: text };
  findHost(site, m[1]!);
  return { host: m[1]!, path: m[2]! };
}

export async function cp(args: string[], io: Io): Promise<number> {
  if (args.length !== 2) throw usage("cp takes a source and a destination");
  const site = readSite(io);
  const sides = args.map((a) => side(site, a));
  const remote = sides.filter((s) => s.host !== undefined);
  if (remote.length !== 1) throw usage("cp needs exactly one side as <host>:<path>");
  const host = findHost(site, remote[0]!.host!);
  // sshCommand reads a leading ":" as the host's side; a local path starting with ":" is written "./:...".
  const rest = sides.map((s) => (s.host !== undefined ? `:${s.path}` : s.path.startsWith(":") ? `./${s.path}` : s.path));
  let argv: string[];
  try {
    argv = sshCommand(host, { program: "scp", rest }).argv;
  } catch (e) {
    fromWays(e);
  }
  await ensureAws(io, host);
  return runProgram(io, argv);
}

import { sshCommand } from "../../../core/src/index.ts";
import { ensureAws, findHost, fromWays, readSite, runProgram, usage, type Io } from "../context.ts";

// `hostx ssh <host> [--] [command...]`: the system's ssh with the composed options; its exit code.
export async function ssh(args: string[], io: Io): Promise<number> {
  const [name, ...rest] = args;
  if (name === undefined || name.startsWith("-")) throw usage("ssh needs a host");
  const command = rest[0] === "--" ? rest.slice(1) : rest;
  const site = readSite(io);
  const host = findHost(site, name);
  let argv: string[];
  try {
    argv = sshCommand(host, { program: "ssh", rest: command }).argv;
  } catch (e) {
    fromWays(e);
  }
  await ensureAws(io, host);
  return runProgram(io, argv);
}

import { ssmShellCommand } from "../../../core/src/index.ts";
import { ensureAws, EXIT, Failure, findHost, fromWays, readSite, runProgram, usage, type Io } from "../context.ts";

// `hostx shell <host>`: SSM's own shell on a host reached through SSM (PowerShell on Windows), for a host with no
// SSH server yet. aws gets the terminal; its exit code is the command's, its messages its own.
export async function shell(args: string[], io: Io): Promise<number> {
  if (args.length !== 1 || args[0]!.startsWith("-")) throw usage("shell takes one host");
  const site = readSite(io);
  const host = findHost(site, args[0]!);
  if (host.via !== "ssm") {
    throw new Failure("open a shell", `'${host.name}' is not reached through SSM (use hostx ssh)`, EXIT.usage);
  }
  let argv: string[];
  try {
    argv = ssmShellCommand(host);
  } catch (e) {
    fromWays(e);
  }
  await ensureAws(io, host);
  return runProgram(io, argv);
}

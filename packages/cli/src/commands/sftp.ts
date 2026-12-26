import { sshCommand } from "../../../core/src/index.ts";
import { ensureAws, findHost, fromWays, readSite, runProgram, usage, type Io } from "../context.ts";

// `hostx sftp <host>`: the system's sftp with the composed options.
export async function sftp(args: string[], io: Io): Promise<number> {
  if (args.length !== 1 || args[0]!.startsWith("-")) throw usage("sftp takes one host");
  const site = readSite(io);
  const host = findHost(site, args[0]!);
  let argv: string[];
  try {
    argv = sshCommand(host, { program: "sftp" }).argv;
  } catch (e) {
    fromWays(e);
  }
  await ensureAws(io, host);
  return runProgram(io, argv);
}

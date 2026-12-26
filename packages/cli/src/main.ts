import { check } from "./commands/check.ts";
import { cp } from "./commands/cp.ts";
import { cred } from "./commands/cred.ts";
import { list } from "./commands/list.ts";
import { sftp } from "./commands/sftp.ts";
import { shell } from "./commands/shell.ts";
import { ssh } from "./commands/ssh.ts";
import { tunnel } from "./commands/tunnel.ts";
import { EXIT, Failure, usage, type Io } from "./context.ts";
import { VERSION } from "./version.ts";

export type { Io } from "./context.ts";

export const HELP = `hostx: one list of hosts, the ways in to them

  hostx check                              read the list, say each error
  hostx list [--json] [group]              the hosts: name, group, via, what each has
  hostx ssh <host> [-- command...]         a shell, or a command, through the system's ssh
  hostx shell <host>                       SSM's own shell, for a host reached through SSM
  hostx sftp <host>                        the system's sftp
  hostx cp <src> <dst>                     the system's scp; one side is <host>:<path>
  hostx tunnel <host> <port> [--local <port>]
                                           the host's port on 127.0.0.1 until Ctrl+C
  hostx cred set <name>                    store a credential's password in the system's keychain
  hostx cred list                          the credentials: name, user, store, whether one is stored
  hostx cred rm <name>                     remove a stored password
  hostx --version | help

The list: hosts.toml and hosts.d/*.toml in the config folder (HOSTX_CONFIG_DIR, else ~/.config/hostx, or
%APPDATA%\\hostx on Windows); the hosts of ~/.ssh/config are in it too.
A host reached through SSM needs the AWS CLI and its Session Manager plugin (docs/ssm.md).
Exit codes: 0 done, 1 the operation failed, 2 usage, 3 the list has errors.`;

const COMMANDS: Record<string, (args: string[], io: Io) => number | Promise<number>> = {
  check,
  list,
  ssh,
  shell,
  sftp,
  cp,
  tunnel,
  cred,
};

// The command line; resolves with the exit code. Nothing here exits the process.
export async function run(argv: string[], io: Io): Promise<number> {
  const [command, ...args] = argv;
  try {
    if (command === undefined) throw usage("no command");
    if (command === "help" || command === "--help" || command === "-h") {
      io.out(HELP);
      return EXIT.done;
    }
    if (command === "--version" || command === "-V") {
      io.out(`hostx ${VERSION}`);
      return EXIT.done;
    }
    const handler = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
    if (handler === undefined) throw usage(`no command '${command}'`);
    return await handler(args, io);
  } catch (e) {
    if (e instanceof Failure) {
      if (e.reason !== "") io.err(`hostx: ${e.operation}: ${e.reason}`);
      return e.code;
    }
    io.err(`hostx: run: ${e instanceof Error ? e.message : String(e)}`);
    return EXIT.failed;
  }
}

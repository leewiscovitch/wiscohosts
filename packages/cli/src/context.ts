import { homedir } from "node:os";
import { join } from "node:path";
import {
  awsAvailable,
  AWS_CLI_DOCS,
  configDir,
  loadList,
  mergeSshHosts,
  sshConfigHostNames,
  SSM_PLUGIN_DOCS,
  type Host,
  type List,
  type SecretStore,
} from "../../core/src/index.ts";

// What every command is given: the IO, and the hosts once the list is read.

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  env: NodeJS.ProcessEnv;
  // Runs a program; resolves with its exit code, rejects with the spawn error (code ENOENT: not on the PATH).
  spawn: (argv: string[], stdio: "inherit" | "pipe") => Promise<number>;
  // Ends a command that stays (tunnel); the command line's Ctrl+C.
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
  // The secret store (else the system's) and a question asked with no echo (else none can be asked).
  store?: SecretStore;
  ask?: (question: string) => Promise<string>;
}

export const EXIT = { done: 0, failed: 1, usage: 2, list: 3 } as const;

// A command's failure, printed as `hostx: <operation>: <cause>` with its exit code.
export class Failure extends Error {
  readonly operation: string;
  readonly reason: string; // "" when the lines are already printed (the list's errors)
  readonly code: number;
  constructor(operation: string, reason: string, code: number = EXIT.failed) {
    super(`${operation}: ${reason}`);
    this.operation = operation;
    this.reason = reason;
    this.code = code;
  }
}

export function usage(cause: string): Failure {
  return new Failure("read the command", `${cause} (hostx help)`, EXIT.usage);
}

export interface Site {
  dir: string; // the config folder
  list: List; // the list's hosts and SSH's own, merged
  listHosts: number; // how many came from the list's files
  sshHosts: number; // how many came from ~/.ssh/config
}

export function home(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || homedir();
}

// Reads the list and SSH's names. List errors are printed and end the command with exit 3.
export function readSite(io: Io): Site {
  const dir = configDir(io.env, io.platform ?? process.platform);
  const list = loadList(dir);
  if (list.errors.length > 0) {
    for (const e of list.errors) io.err(`${e.file}: ${e.where}: ${e.what}`);
    throw new Failure("read the list", "", EXIT.list);
  }
  const h = home(io.env);
  const merged = mergeSshHosts(list, sshConfigHostNames(join(h, ".ssh", "config"), h));
  return { dir, list: merged, listHosts: list.hosts.length, sshHosts: merged.hosts.length - list.hosts.length };
}

export function noListLine(site: Site): string | undefined {
  if (site.list.files.length > 0) return undefined;
  return `no list yet: hosts go in ${join(site.dir, "hosts.toml")}`;
}

export function findHost(site: Site, name: string): Host {
  const host = site.list.hosts.find((h) => h.name === name);
  if (host !== undefined) return host;
  const near = nearest(name, site.list.hosts.map((h) => h.name));
  throw new Failure("find the host", `no host '${name}'${near === undefined ? "" : ` (did you mean '${near}'?)`}`);
}

// The closest name by edit distance, if it is close: at most 2 edits, and fewer than half the name's length.
function nearest(name: string, names: string[]): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const n of names) {
    const d = distance(name.toLowerCase(), n.toLowerCase());
    if (d < bestD) [best, bestD] = [n, d];
  }
  return bestD <= 2 && bestD * 2 < name.length ? best : undefined;
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

// A `ways:` or `cred:` error from the library becomes the command's own line.
export function fromWays(e: unknown): never {
  const m = e instanceof Error ? /^(?:ways|cred): ([^:]+): (.*)$/s.exec(e.message) : null;
  if (m) throw new Failure(m[1]!, m[2]!);
  throw e;
}

// Runs a program with the terminal handed over and returns its exit code.
export async function runProgram(io: Io, argv: string[], stdio: "inherit" | "pipe" = "inherit"): Promise<number> {
  try {
    return await io.spawn(argv, stdio);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Failure(`run ${argv[0]}`, `${argv[0]} is not on the PATH`);
    throw new Failure(`run ${argv[0]}`, e instanceof Error ? e.message : String(e));
  }
}

// A host reached through SSM needs the user's aws and its plugin; without them ssh's ProxyCommand would fail with
// a line that names neither, so each is asked for first. Other hosts pass at once.
export async function ensureAws(io: Io, host: Host): Promise<void> {
  if (host.via !== "ssm") return;
  const has = await awsAvailable((argv) => io.spawn(argv, "pipe"));
  const op = `reach '${host.name}' through SSM`;
  if (!has.aws) throw new Failure(op, `the AWS CLI is not installed (${AWS_CLI_DOCS})`);
  if (!has.plugin) throw new Failure(op, `the Session Manager plugin is not installed (${SSM_PLUGIN_DOCS})`);
}

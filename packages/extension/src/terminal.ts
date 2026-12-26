import { spawn } from "node:child_process";
import {
  awsAvailable,
  childEnv,
  sshCommand,
  ssmShellCommand,
  type Probe,
} from "../../core/src/index.ts";
import { Failure, findHost, readSite, type Io } from "../../cli/src/context.ts";

// What a terminal of VS Code's runs for a host: the system's ssh (or, for SSM's own shell, aws) itself, with the
// command line the core composes, exactly as `hostx ssh` and `hostx shell` would run it. The program is the
// terminal's own process: on Windows VS Code's program has no console to hand down, so a console program started
// below it would get a hidden console of its own (proof 2).

export interface Launch {
  name: string;
  shellPath: string;
  shellArgs: string[];
  env: NodeJS.ProcessEnv;
}

export interface Refusal {
  message: string; // person-facing: what didn't happen, then the next move
}

export interface LaunchDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  probe?: Probe; // runs a program with no terminal, for the aws check
}

export async function terminalLaunch(
  hostName: string,
  kind: "ssh" | "shell",
  deps: LaunchDeps = {},
): Promise<Launch | Refusal> {
  const env = deps.env ?? process.env;
  const errors: string[] = [];
  const io: Io = {
    out: () => {},
    err: (s) => errors.push(s),
    env,
    platform: deps.platform ?? process.platform,
    spawn: () => Promise.reject(new Error("no programs here")),
  };
  try {
    const site = readSite(io);
    const host = findHost(site, hostName);
    if (kind === "shell" && host.via !== "ssm") {
      return { message: `SSM's shell didn't open: '${host.name}' isn't reached through SSM. Open a terminal instead.` };
    }
    const argv = kind === "shell" ? ssmShellCommand(host) : sshCommand(host, { program: "ssh" }).argv;
    if (host.via === "ssm") {
      const has = await awsAvailable(deps.probe ?? realProbe(env));
      if (!has.aws) return { message: `The terminal didn't open: the AWS CLI isn't installed. Install it, then try again.` };
      if (!has.plugin) {
        return { message: `The terminal didn't open: AWS's Session Manager plugin isn't installed. Install it, then try again.` };
      }
    }
    return { name: host.name, shellPath: argv[0]!, shellArgs: argv.slice(1), env: childEnv(env) };
  } catch (e) {
    if (e instanceof Failure && e.operation === "read the list") {
      return { message: `The terminal didn't open: the list has errors. Run "hostx check" to see them.` };
    }
    if (e instanceof Failure) return { message: `The terminal didn't open: ${e.reason}.` };
    const m = e instanceof Error ? /^(?:ways|cred): [^:]+: (.*)$/s.exec(e.message) : null;
    if (m) return { message: `The terminal didn't open: ${m[1]}.` };
    throw e;
  }
}

function realProbe(env: NodeJS.ProcessEnv): Probe {
  return (argv) =>
    new Promise((resolve, reject) => {
      const child = spawn(argv[0]!, argv.slice(1), { stdio: "ignore", env: childEnv(env), windowsHide: true });
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? 1));
    });
}

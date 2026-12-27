import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { childEnv } from "../env.ts";
import { withLocalPort, type PortConn } from "../ways.ts";

// A port of a host, opened: what `portPlan` planned, made into one connection.
//   tcp          a socket to the address
//   command      the site's command (a relay, `ssh -W`) run by the system's shell, its stdin and stdout the connection
//   ssm-forward  aws's port forward started with a free local port, which is tried until it takes a connection
//                (that connection is the one used), the child ending first, or waitMs
// close() ends the connection and every child it started, with their own children: the shell does not exec the
// site's command, and aws leaves its session plugin behind when it is ended. So on POSIX a child starts in a
// process group of its own (which also leaves it no terminal to ask on: a relay that prompts fails, as the
// files' BatchMode does) and the group is ended; on Windows `taskkill /T` ends the tree. Each child's stderr goes
// to deps.stderr (default: this process's stderr); the last of it is kept for the cause when aws ends first.

export interface PortDeps {
  spawn?: typeof nodeSpawn;
  stderr?: (text: string) => void;
  waitMs?: number; // ssm-forward: how long the local port may take to open; 30 000
}

export interface OpenPort {
  stream: Duplex;
  close(): void;
}

export class PortError extends Error {
  operation: string;
  cause: string;
  constructor(operation: string, cause: string) {
    super(`${operation}: ${cause}`);
    this.name = "PortError";
    this.operation = operation;
    this.cause = cause;
  }
}

const TRY_EVERY_MS = 200;

function code(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  return err.code ?? err.message;
}

function tcp(host: string, port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(port, host);
    const fail = (e: Error) => {
      s.destroy();
      reject(e);
    };
    s.once("error", fail);
    s.once("connect", () => {
      s.off("error", fail);
      resolve(s);
    });
  });
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const p = (server.address() as AddressInfo).port;
  await new Promise((r) => server.close(r));
  return p;
}

// A child whose stderr is passed on and its tail kept; started() settles on spawn or on its error.
function start(
  argv: string[] | string,
  deps: PortDeps,
): { child: ChildProcess; tail: () => string; started: Promise<void> } {
  const run = deps.spawn ?? nodeSpawn;
  const out = deps.stderr ?? ((t: string) => void process.stderr.write(t));
  const opts = {
    stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
    env: childEnv(process.env),
    detached: process.platform !== "win32",
    windowsHide: true,
  };
  const child =
    typeof argv === "string" ? run(argv, { ...opts, shell: true }) : run(argv[0]!, argv.slice(1), opts);
  let kept = "";
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (t: string) => {
    out(t);
    kept = (kept + t).slice(-2000);
  });
  const started = new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  const tail = () =>
    kept
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "")
      .at(-1) ?? "";
  return { child, tail, started };
}

// Ends the child and what it started; its group may outlive it (a shell that ended first), so it is always tried.
function stop(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) return;
    nodeSpawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

export async function openPort(conn: PortConn, deps: PortDeps = {}): Promise<OpenPort> {
  if (conn.kind === "tcp") {
    let s: Socket;
    try {
      s = await tcp(conn.host, conn.port);
    } catch (e) {
      throw new PortError(`reach ${conn.host}:${conn.port}`, code(e));
    }
    return { stream: s, close: () => s.destroy() };
  }

  if (conn.kind === "command") {
    const { child, started } = start(conn.command, deps);
    try {
      await started;
    } catch (e) {
      throw new PortError("run the relay", (e as Error).message);
    }
    const stream = Duplex.from({ writable: child.stdin!, readable: child.stdout! });
    stream.on("error", () => stop(child));
    child.stdin!.on("error", () => stream.destroy());
    return {
      stream,
      close: () => {
        stream.destroy();
        stop(child);
      },
    };
  }

  // ssm-forward
  const op = "start the port forward";
  const local = await freePort();
  const filled = withLocalPort(conn, local) as { argv: string[] };
  const { child, tail, started } = start(filled.argv, deps);
  try {
    await started;
  } catch (e) {
    throw new PortError(op, (e as NodeJS.ErrnoException).code === "ENOENT" ? `${filled.argv[0]} is not on the PATH` : (e as Error).message);
  }
  let ended: string | undefined;
  child.once("exit", (c, sig) => {
    ended = sig !== null ? `ended by ${sig}` : `ended with exit ${c}`;
  });
  const deadline = Date.now() + (deps.waitMs ?? 30_000);
  for (;;) {
    if (ended !== undefined) {
      // stderr may still be draining after exit: a moment for its last line.
      await new Promise((r) => setTimeout(r, 50));
      const said = tail();
      throw new PortError(op, said === "" ? `aws ${ended}` : `aws ${ended}: ${said}`);
    }
    try {
      const s = await tcp("127.0.0.1", local);
      s.on("close", () => stop(child));
      child.once("exit", () => s.destroy());
      return {
        stream: s,
        close: () => {
          s.destroy();
          stop(child);
        },
      };
    } catch {
      // not open yet
    }
    if (Date.now() >= deadline) {
      stop(child);
      throw new PortError(op, `127.0.0.1:${local} didn't open in ${Math.round((deps.waitMs ?? 30_000) / 1000)} s`);
    }
    await new Promise((r) => setTimeout(r, TRY_EVERY_MS));
  }
}

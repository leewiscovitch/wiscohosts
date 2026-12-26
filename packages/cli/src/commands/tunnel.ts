import { spawn, type ChildProcess } from "node:child_process";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { portPlan, withLocalPort, type PortConn } from "../../../core/src/index.ts";
import { ensureAws, EXIT, Failure, findHost, fromWays, readSite, runProgram, usage, type Io } from "../context.ts";

// `hostx tunnel <host> <port> [--local <port>]`: a host's port on 127.0.0.1, printed as `127.0.0.1:<port>`,
// open until interrupted. A tcp or command plan is served here, one connection or one command per client; an
// ssm plan is AWS's own forward, run with the local port filled in.

function port(text: string | undefined, what: string): number {
  if (text === undefined || !/^[0-9]{1,5}$/.test(text) || Number(text) < 1 || Number(text) > 65535) {
    throw usage(`${what} must be a port, 1 to 65535`);
  }
  return Number(text);
}

function parse(args: string[]): { name: string; remote: number; local?: number } {
  const plain: string[] = [];
  let local: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--local") local = port(args[++i], "--local");
    else if (a.startsWith("-")) throw usage(`tunnel has no option ${a}`);
    else plain.push(a);
  }
  if (plain.length !== 2) throw usage("tunnel takes a host and a port");
  return { name: plain[0]!, remote: port(plain[1], "the port"), local };
}

async function listen(server: Server, localPort: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => {
      const cause = e.code === "EADDRINUSE" ? `port ${localPort} on 127.0.0.1 is taken` : (e.code ?? e.message);
      reject(new Failure("open the tunnel", cause));
    });
    server.listen(localPort, "127.0.0.1", () => resolve());
  });
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const server = createServer();
  const p = await listen(server, 0);
  await new Promise((r) => server.close(r));
  return p;
}

// One client: a connection to the host's port, or the plan's command with the client on its stdin and stdout.
function serveOne(client: Socket, conn: PortConn, io: Io, children: Set<ChildProcess>): void {
  if (conn.kind === "tcp") {
    const upstream = connect(conn.port, conn.host);
    upstream.on("error", (e: NodeJS.ErrnoException) => {
      io.err(`hostx: reach ${conn.host}:${conn.port}: ${e.code ?? e.message}`);
      client.destroy();
    });
    client.on("error", () => upstream.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    client.pipe(upstream).pipe(client);
    return;
  }
  if (conn.kind !== "command") return;
  // The command is the site's relay text (or ssh -W), run by the system's shell as the site wrote it.
  const child = spawn(conn.command, { shell: true, stdio: ["pipe", "pipe", "inherit"] });
  children.add(child);
  child.on("error", (e) => {
    io.err(`hostx: run the relay: ${e.message}`);
    client.destroy();
  });
  child.on("exit", () => {
    children.delete(child);
    client.end();
  });
  client.on("error", () => child.kill());
  client.on("close", () => child.kill());
  client.pipe(child.stdin!);
  child.stdout!.pipe(client);
  child.stdin!.on("error", () => client.destroy());
}

export async function tunnel(args: string[], io: Io): Promise<number> {
  const { name, remote, local } = parse(args);
  const site = readSite(io);
  const host = findHost(site, name);
  let plan: PortConn;
  try {
    plan = portPlan(host, remote);
  } catch (e) {
    fromWays(e);
  }

  if (plan.kind === "ssm-forward") {
    await ensureAws(io, host);
    const localPort = local ?? (await freePort());
    const filled = withLocalPort(plan, localPort);
    io.out(`127.0.0.1:${localPort}`);
    return runProgram(io, (filled as { argv: string[] }).argv);
  }

  const children = new Set<ChildProcess>();
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    serveOne(client, plan, io, children);
  });
  const bound = await listen(server, local ?? 0);
  io.out(`127.0.0.1:${bound}`);
  await new Promise<void>((resolve) => {
    if (io.signal === undefined) return;
    if (io.signal.aborted) return resolve();
    io.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  for (const s of sockets) s.destroy();
  for (const c of children) c.kill();
  await new Promise((r) => server.close(r));
  return EXIT.done;
}

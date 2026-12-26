import { ADDRESS, INSTANCE, NAME, REGION, USER } from "./list.ts";
import type { Host } from "./types.ts";

// How a host is reached: the system's ssh, sftp or scp with the options its `via` needs, and how a port other
// than SSH's is reached. Nothing here opens anything. Every value put into a command is checked again here
// (a Host may come from somewhere other than the list), so none can be read as an option or by a shell.

export interface SshInvocation {
  argv: string[]; // argv[0] is the program
}

export type PortConn =
  | { kind: "tcp"; host: string; port: number }
  | { kind: "command"; command: string }
  | { kind: "ssm-forward"; argv: string[] };

// The local port's place in an ssm-forward's argv, filled by withLocalPort once a free port is known.
const LOCAL = "{local}";

function fail(operation: string, cause: string): never {
  throw new Error(`ways: ${operation}: ${cause}`);
}

function need(host: Host, key: keyof Host, re: RegExp, what: string, operation: string): string {
  const v = host[key];
  if (v === undefined) fail(operation, `${host.name} has no ${key}`);
  if (typeof v !== "string" || !re.test(v)) fail(operation, `${host.name}'s ${key} is not ${what}`);
  return v;
}

function isPort(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

function sshPort(host: Host, operation: string): number {
  const p = host.ssh_port ?? 22;
  if (!isPort(p)) fail(operation, `${host.name}'s ssh_port is not a port`);
  return p;
}

function name(host: Host, operation: string): string {
  if (!NAME.test(host.name)) fail(operation, "the host's name is not a plain name");
  return host.name;
}

function withUser(host: Host, target: string, operation: string): string {
  if (host.ssh_user === undefined) return target;
  if (!USER.test(host.ssh_user)) fail(operation, `${host.name}'s ssh_user is not a plain user name`);
  return `${host.ssh_user}@${target}`;
}

export function ssmSshProxy(host: Host): string {
  const op = "build the ssm proxy";
  const instance = need(host, "instance", INSTANCE, "an instance id", op);
  const profile = need(host, "aws_profile", NAME, "a plain name", op);
  const region = need(host, "aws_region", REGION, "a region name", op);
  return (
    `aws ssm start-session --target ${instance} --document-name AWS-StartSSHSession ` +
    `--parameters portNumber=%p --profile ${profile} --region ${region}`
  );
}

export function relayCommand(host: Host, port: number): string {
  const op = "fill the relay";
  if (typeof host.relay !== "string" || !host.relay.includes("{host}") || !host.relay.includes("{port}")) {
    fail(op, `${host.name}'s relay doesn't hold {host} and {port}`);
  }
  const target = host.address ?? host.name;
  if (!ADDRESS.test(target)) fail(op, "the address is not a host name");
  if (!isPort(port)) fail(op, "the port is not a port");
  return host.relay.replaceAll("{host}", target).replaceAll("{port}", String(port));
}

// The options and the destination for each via; the port option's letter differs by program.
function route(host: Host, op: string): { options: string[]; port?: number; destination: string } {
  switch (host.via) {
    case "direct": {
      const address = need(host, "address", ADDRESS, "a host name or an address", op);
      return { options: [], port: sshPort(host, op), destination: withUser(host, address, op) };
    }
    case "ssm":
      return {
        options: ["-o", `ProxyCommand=${ssmSshProxy(host)}`, "-o", `HostKeyAlias=hostx-${name(host, op)}`],
        port: sshPort(host, op),
        destination: withUser(host, name(host, op), op),
      };
    case "relay": {
      // ssh reads `%` in a ProxyCommand as its own tokens: the relay's text is the site's, taken as it is.
      const proxy = relayCommand(host, sshPort(host, op)).replaceAll("%", "%%");
      return {
        options: ["-o", `ProxyCommand=${proxy}`, "-o", `HostKeyAlias=hostx-${name(host, op)}`],
        destination: withUser(host, name(host, op), op),
      };
    }
    case "ssh-config":
      // SSH's own file says it all: user, port and the rest are its.
      return { options: [], destination: need(host, "ssh_host", NAME, "a plain name", op) };
    default:
      return fail(op, `${host.name} has no known via`);
  }
}

// ssh: `ssh [options] dest`, or `ssh [options] -- dest command...` (ssh reads options after the destination too,
// so `--` ends them before it). sftp: `sftp [options] -- dest`. scp: `scp [options] -- paths...`, where a path
// starting with ":" is on this host (`:/tmp/a` becomes `dest:/tmp/a`); a local path holding ":" is written
// `./a:b`, as scp itself needs.
export function sshCommand(host: Host, opts: { program: "ssh" | "sftp" | "scp"; rest?: string[] }): SshInvocation {
  const { program } = opts;
  const rest = opts.rest ?? [];
  const op = `build the ${program} command`;
  const r = route(host, op);
  const argv: string[] = [program];
  if (r.port !== undefined && r.port !== 22) argv.push(program === "ssh" ? "-p" : "-P", String(r.port));
  argv.push(...r.options);
  if (program === "ssh") {
    if (rest.length === 0) argv.push(r.destination);
    else argv.push("--", r.destination, ...rest);
  } else if (program === "sftp") {
    if (rest.length > 0) fail(op, "sftp takes no arguments after the host");
    argv.push("--", r.destination);
  } else {
    if (rest.length === 0) fail(op, "scp needs the paths to copy");
    argv.push("--", ...rest.map((p) => (p.startsWith(":") ? `${r.destination}${p}` : p)));
  }
  return { argv };
}

// The files' connection: the system's ssh running the host's sftp subsystem, its stdin and stdout the protocol.
// BatchMode: it never asks (an unknown host key or a password is the terminal's to settle, once).
export function sftpPipe(host: Host): SshInvocation {
  const op = "build the sftp pipe";
  const r = route(host, op);
  const argv: string[] = ["ssh"];
  if (r.port !== undefined && r.port !== 22) argv.push("-p", String(r.port));
  argv.push(...r.options, "-o", "BatchMode=yes", "-s", "--", r.destination, "sftp");
  return { argv };
}

export function portPlan(host: Host, port: number): PortConn {
  const op = "plan the port";
  if (!isPort(port)) fail(op, "the port is not a port");
  switch (host.via) {
    case "direct":
      return { kind: "tcp", host: need(host, "address", ADDRESS, "a host name or an address", op), port };
    case "relay":
      return { kind: "command", command: relayCommand(host, port) };
    case "ssh-config":
      return { kind: "command", command: `ssh -W localhost:${port} ${need(host, "ssh_host", NAME, "a plain name", op)}` };
    case "ssm":
      return {
        kind: "ssm-forward",
        argv: [
          "aws", "ssm", "start-session", "--target", need(host, "instance", INSTANCE, "an instance id", op),
          "--document-name", "AWS-StartPortForwardingSession",
          "--parameters", `portNumber=${port},localPortNumber=${LOCAL}`,
          "--profile", need(host, "aws_profile", NAME, "a plain name", op),
          "--region", need(host, "aws_region", REGION, "a region name", op),
        ],
      };
    default:
      return fail(op, `${host.name} has no known via`);
  }
}

// Puts the free local port the caller found into an ssm-forward's argv; other plans are returned as they are.
export function withLocalPort(conn: PortConn, localPort: number): PortConn {
  if (conn.kind !== "ssm-forward") return conn;
  if (!isPort(localPort)) fail("plan the port", "the local port is not a port");
  return { kind: "ssm-forward", argv: conn.argv.map((a) => a.replace(LOCAL, String(localPort))) };
}

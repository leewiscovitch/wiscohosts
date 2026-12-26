import { spawn as nodeSpawn } from "node:child_process";
import { join } from "node:path";
import { childEnv } from "../../core/src/index.ts";

// The bundled CLI (dist/hostx.cjs, beside the extension's own file) run by VS Code's own program as Node: with
// ELECTRON_RUN_AS_NODE=1, Code.exe (or code) is a Node of its own and runs the file. Nothing is installed but
// VS Code. The variable is set for the CLI only; the CLI drops it again for its own children (childEnv).

export interface Invocation {
  file: string;
  args: string[];
  env: { ELECTRON_RUN_AS_NODE: "1" };
}

export function cliInvocation(execPath: string, cliPath: string, args: string[]): Invocation {
  return { file: execPath, args: [cliPath, ...args], env: { ELECTRON_RUN_AS_NODE: "1" } };
}

// The bundle's path: dist/hostx.cjs next to dist/extension.cjs (the extension is one CommonJS file there).
export function bundledCliPath(): string {
  return join(__dirname, "hostx.cjs");
}

export interface CliChild {
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  once(event: "close", listener: (code: number | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
}

export type Spawn = (
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; windowsHide: true; stdio: ["ignore", "pipe", "pipe"] },
) => CliChild;

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CliDeps {
  spawn?: Spawn;
  execPath?: string;
  cliPath?: string;
  env?: NodeJS.ProcessEnv;
}

// Runs the CLI as a child with no terminal (stdin closed) and resolves with its exit code and its output as text.
// Rejects only when the program can't be started at all.
export function runCli(args: string[], deps: CliDeps = {}): Promise<CliResult> {
  const spawn = deps.spawn ?? (nodeSpawn as unknown as Spawn);
  const inv = cliInvocation(deps.execPath ?? process.execPath, deps.cliPath ?? bundledCliPath(), args);
  const env = { ...childEnv(deps.env ?? process.env), ...inv.env };
  return new Promise((resolve, reject) => {
    const child = spawn(inv.file, inv.args, { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => out.push(Buffer.from(b)));
    child.stderr.on("data", (b: Buffer) => err.push(Buffer.from(b)));
    child.once("error", reject);
    child.once("close", (code) =>
      resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }),
    );
  });
}

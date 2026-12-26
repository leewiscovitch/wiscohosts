import { spawn } from "node:child_process";
import { childEnv } from "../env.ts";

// How the stores and the `command` store run a program: an argv (never a shell), what goes to its stdin, and its
// stdout and stderr back as text. A secret only ever travels in `input` or in the result, never in argv.

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  input?: string; // written to stdin, then closed; without it stdin is the terminal's (`inherit`)
  stderr?: "pipe" | "inherit"; // `inherit`: the program's own messages go to the terminal, not into the result
}

// Resolves with the exit code; rejects with the spawn error (code ENOENT: not on the PATH).
export type Exec = (argv: string[], options?: ExecOptions) => Promise<ExecResult>;

export const realExec: Exec = (argv, options = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      stdio: [options.input === undefined ? "inherit" : "pipe", "pipe", options.stderr ?? "pipe"],
      env: childEnv(process.env),
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout!.on("data", (b: Buffer) => out.push(b));
    child.stderr?.on("data", (b: Buffer) => err.push(b));
    child.once("error", reject);
    child.once("close", (code) =>
      resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }),
    );
    if (options.input !== undefined) {
      child.stdin!.on("error", () => {}); // a program that exits without reading: its exit code says what happened
      child.stdin!.end(options.input, "utf8");
    }
  });

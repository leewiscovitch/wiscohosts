import { spawn } from "node:child_process";
import { constants } from "node:os";
import { run } from "./main.ts";

// The `hostx` program: run() with the process's own IO. Ctrl+C ends a tunnel through the signal; while a child
// (ssh, sftp, scp, aws) has the terminal, the child gets Ctrl+C itself and hostx waits for its exit code.
const ac = new AbortController();
process.on("SIGINT", () => ac.abort());
process.on("SIGTERM", () => ac.abort());

void run(process.argv.slice(2), {
  out: (s) => process.stdout.write(`${s}\n`),
  err: (s) => process.stderr.write(`${s}\n`),
  env: process.env,
  signal: ac.signal,
  spawn: (argv, stdio) =>
    new Promise((resolve, reject) => {
      const child = spawn(argv[0]!, argv.slice(1), { stdio });
      child.once("error", reject);
      child.once("exit", (c, signal) => resolve(c ?? 128 + (signal === null ? 0 : constants.signals[signal])));
    }),
}).then((code) => {
  process.exitCode = code;
});

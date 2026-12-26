import { spawn } from "node:child_process";
import type { SshInvocation } from "../ways.ts";
import type { SftpTransport } from "./client.ts";

// ssh's stderr kept for the message when the connection ends: the end of it is what says why.
const STDERR_KEEP = 16 * 1024;

// One `ssh -s sftp` process as a transport. env is the child's whole environment (childEnv(...) by the caller).
export function spawnTransport(inv: SshInvocation, env: NodeJS.ProcessEnv): SftpTransport {
  const [program, ...args] = inv.argv;
  if (program === undefined) throw new Error("sftp: start ssh: the command is empty");
  const child = spawn(program, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d: string) => {
    stderr = (stderr + d).slice(-STDERR_KEEP);
  });
  child.stdin.on("error", () => {}); // the end is reported by `ended`
  const ended = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.on("error", (e) => resolve({ code: null, stderr: `${stderr}\n${program}: ${e.message}` }));
    child.on("close", (code) => resolve({ code, stderr }));
  });
  return {
    input: child.stdin,
    output: child.stdout,
    ended,
    kill: () => {
      child.kill();
    },
  };
}

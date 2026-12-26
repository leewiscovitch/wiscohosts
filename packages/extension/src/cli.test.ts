import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { cliInvocation, runCli, type Spawn } from "./cli.ts";

test("cli_invocation_runs_exec_path_as_node", () => {
  const inv = cliInvocation("/opt/code/code", "/ext/dist/hostx.cjs", ["list", "--json"]);
  assert.deepEqual(inv, {
    file: "/opt/code/code",
    args: ["/ext/dist/hostx.cjs", "list", "--json"],
    env: { ELECTRON_RUN_AS_NODE: "1" },
  });
});

// A stand-in child: records what it was started with, answers with the given output and code.
function fakeSpawn(answer: { code: number; stdout?: string; stderr?: string }) {
  const calls: { file: string; args: string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
  const spawn: Spawn = (file, args, options) => {
    calls.push({ file, args, env: options.env });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    setImmediate(() => {
      child.stdout.end(answer.stdout ?? "");
      child.stderr.end(answer.stderr ?? "");
      child.emit("close", answer.code);
    });
    return child;
  };
  return { spawn, calls };
}

test("run_cli_returns_code_and_output", async () => {
  const { spawn, calls } = fakeSpawn({ code: 0, stdout: "hostx 9.9.9\n" });
  const r = await runCli(["--version"], { spawn, execPath: "/code", cliPath: "/ext/hostx.cjs" });
  assert.deepEqual(r, { code: 0, stdout: "hostx 9.9.9\n", stderr: "" });
  assert.equal(calls[0]!.file, "/code");
  assert.deepEqual(calls[0]!.args, ["/ext/hostx.cjs", "--version"]);
});

test("run_cli_sets_run_as_node_only_for_the_cli", async () => {
  const { spawn, calls } = fakeSpawn({ code: 1, stderr: "hostx: x: y\n" });
  const r = await runCli(["check"], { spawn, execPath: "/code", cliPath: "/c", env: { PATH: "/bin", ELECTRON_RUN_AS_NODE: "0" } });
  assert.equal(r.code, 1);
  assert.deepEqual(calls[0]!.env, { PATH: "/bin", ELECTRON_RUN_AS_NODE: "1" });
});

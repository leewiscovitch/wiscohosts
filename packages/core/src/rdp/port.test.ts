import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo, type Server } from "node:net";
import type { Duplex } from "node:stream";
import { openPort, PortError } from "./port.ts";

async function echoServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((c) => c.pipe(c));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, port: (server.address() as AddressInfo).port };
}

async function roundTrip(stream: Duplex, text: string): Promise<string> {
  stream.write(text);
  return await new Promise<string>((resolve, reject) => {
    stream.once("data", (d: Buffer) => resolve(d.toString()));
    stream.once("error", reject);
  });
}

// A spawn that keeps what it started, so a test can wait for the child's end.
function keeping(): { children: ChildProcess[]; spawn: typeof spawn } {
  const children: ChildProcess[] = [];
  const wrapped = ((...args: Parameters<typeof spawn>) => {
    const c = spawn(...args);
    children.push(c);
    return c;
  }) as typeof spawn;
  return { children, spawn: wrapped };
}

const exited = (c: ChildProcess): Promise<void> =>
  c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise((r) => c.once("exit", () => r()));

test("tcp_opens_a_socket", async () => {
  const { server, port } = await echoServer();
  const p = await openPort({ kind: "tcp", host: "127.0.0.1", port });
  assert.equal(await roundTrip(p.stream, "hello"), "hello");
  p.close();
  server.close();
});

test("tcp_refused_says_where", async () => {
  const { server, port } = await echoServer();
  await new Promise((r) => server.close(r));
  await assert.rejects(
    openPort({ kind: "tcp", host: "127.0.0.1", port }),
    (e: unknown) => e instanceof PortError && e.message === `reach 127.0.0.1:${port}: ECONNREFUSED`,
  );
});

test("a_command_is_the_connection", async () => {
  const { server, port } = await echoServer();
  const relay =
    `"${process.execPath}" -e "const s=require('node:net').connect(${port},'127.0.0.1');` +
    `process.stdin.pipe(s).pipe(process.stdout)"`;
  const k = keeping();
  const p = await openPort({ kind: "command", command: relay }, { spawn: k.spawn });
  assert.equal(await roundTrip(p.stream, "hello"), "hello");
  p.close();
  await exited(k.children[0]!);
  server.close();
});

test("close_ends_the_child", async () => {
  // The shell runs the command as a child of its own: both must end, not only the shell.
  const k = keeping();
  let said = "";
  const p = await openPort(
    { kind: "command", command: `"${process.execPath}" -e "process.stderr.write(process.pid + '\\n'); setInterval(() => {}, 1000)"` },
    { spawn: k.spawn, stderr: (t) => (said += t) },
  );
  for (let i = 0; i < 100 && !said.includes("\n"); i++) await new Promise((r) => setTimeout(r, 20));
  const inner = Number(said.trim());
  assert.ok(inner > 0, `the command's pid: ${said}`);
  p.close();
  await exited(k.children[0]!);
  let alive = true;
  for (let i = 0; i < 100 && alive; i++) {
    try {
      process.kill(inner, 0);
      await new Promise((r) => setTimeout(r, 20));
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, "the command under the shell ended too");
});

test("ssm_forward_waits_for_the_port", async () => {
  // A stand-in for aws: it opens the local port it was given only after a while, then echoes.
  const late =
    "setTimeout(() => require('node:net').createServer((c) => c.pipe(c)).listen({local}, '127.0.0.1'), 600);";
  const k = keeping();
  const started = Date.now();
  const p = await openPort({ kind: "ssm-forward", argv: [process.execPath, "-e", late] }, { spawn: k.spawn });
  assert.ok(Date.now() - started >= 500, "it waited for the port");
  assert.equal(await roundTrip(p.stream, "hello"), "hello");
  p.close();
  await exited(k.children[0]!);
});

test("ssm_forward_that_ends_says_why", async () => {
  const k = keeping();
  const quits = "process.stderr.write('SessionManagerPlugin is not found\\n'); process.exit(255)";
  await assert.rejects(
    openPort({ kind: "ssm-forward", argv: [process.execPath, "-e", quits] }, { spawn: k.spawn, stderr: () => {} }),
    (e: unknown) =>
      e instanceof PortError &&
      e.message.startsWith("start the port forward: ") &&
      e.message.includes("SessionManagerPlugin is not found"),
  );
});

test("ssm_forward_that_never_opens_times_out_and_ends_the_child", async () => {
  const k = keeping();
  await assert.rejects(
    openPort(
      { kind: "ssm-forward", argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"] },
      { spawn: k.spawn, waitMs: 400 },
    ),
    (e: unknown) => e instanceof PortError && /didn't open/.test(e.message),
  );
  await exited(k.children[0]!);
});

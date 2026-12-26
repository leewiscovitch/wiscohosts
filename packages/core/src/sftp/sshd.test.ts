import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { childEnv } from "../env.ts";
import { SftpClient, SftpError } from "./client.ts";
import { spawnTransport } from "./transport.ts";

// The client against a real OpenSSH: an sshd of the test's own, as the test's user, on a free port of
// 127.0.0.1, with its own host key, user key and configuration in a temporary folder; the client runs through
// the system's ssh with that configuration. HOSTX_EXPECT_SSHD=1 makes a missing sshd a failure, not a skip.
const SSHD = "/usr/sbin/sshd";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

async function listening(port: number, ms: number): Promise<void> {
  const until = Date.now() + ms;
  for (;;) {
    const ok = await new Promise<boolean>((r) => {
      const c = connect(port, "127.0.0.1", () => (c.destroy(), r(true)));
      c.on("error", () => r(false));
    });
    if (ok) return;
    if (Date.now() > until) throw new Error(`sshd: start: nothing listens on ${port} after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

test("sshd_round_trip_of_every_method", async (t) => {
  if (process.platform === "win32" || !existsSync(SSHD)) {
    if (process.env.HOSTX_EXPECT_SSHD === "1") assert.fail(`no ${SSHD}, and HOSTX_EXPECT_SSHD=1`);
    t.skip(`no ${SSHD} here: the client against a real sshd is not run`);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "hostx-sshd-"));
  const sshd = { kill: () => {} };
  try {
    const port = await freePort();
    for (const k of ["host", "user"]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(dir, k)]);
    writeFileSync(join(dir, "authorized_keys"), readFileSync(join(dir, "user.pub")));
    writeFileSync(join(dir, "known_hosts"), `[127.0.0.1]:${port} ${readFileSync(join(dir, "host.pub"), "utf8")}`);
    writeFileSync(join(dir, "sshd_config"), [
      `Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${join(dir, "host")}`, "PidFile none",
      `AuthorizedKeysFile ${join(dir, "authorized_keys")}`, "StrictModes no", "UsePAM no",
      "PasswordAuthentication no", "KbdInteractiveAuthentication no", "Subsystem sftp internal-sftp", "LogLevel ERROR",
    ].join("\n") + "\n");
    writeFileSync(join(dir, "ssh_config"), [
      "Host hostx-test", "  HostName 127.0.0.1", `  Port ${port}`, `  User ${userInfo().username}`,
      `  IdentityFile ${join(dir, "user")}`, "  IdentitiesOnly yes", "  IdentityAgent none",
      `  UserKnownHostsFile ${join(dir, "known_hosts")}`, "  GlobalKnownHostsFile /dev/null",
      "  StrictHostKeyChecking yes", "  BatchMode yes", "  LogLevel ERROR",
    ].join("\n") + "\n");
    const child = spawn(SSHD, ["-D", "-e", "-f", join(dir, "sshd_config")], { stdio: ["ignore", "ignore", "pipe"] });
    let sshdErr = "";
    child.stderr.on("data", (d) => (sshdErr += d));
    sshd.kill = () => child.kill();
    await listening(port, 5000).catch((e) => assert.fail(`${e.message}: ${sshdErr}`));

    const transport = spawnTransport({ argv: ["ssh", "-F", join(dir, "ssh_config"), "-s", "--", "hostx-test", "sftp"] }, childEnv(process.env));
    const c = await SftpClient.open(transport, { timeoutMs: 10_000 });
    assert.equal(c.extensions.get("posix-rename@openssh.com"), "1");
    const work = join(dir, "work");
    assert.equal(await c.realpath(join(dir, ".", "work", "..")), dir);
    await c.mkdir(work);
    assert.equal((await c.stat(work)).isDirectory, true);
    assert.equal(await kind(c.mkdir(work)), "exists");

    const big = randomBytes(20 * 1024 * 1024);
    const name = join(work, "a b#1%é.bin");
    let last = 0;
    await c.writeFile(name, big, { create: true, overwrite: false, onProgress: (d) => (last = d) });
    assert.equal(last, big.length);
    assert.ok(readFileSync(name).equals(big), "the file on disk is what was sent");
    assert.ok(Buffer.from(await c.readFile(name)).equals(big), "and what comes back");
    assert.equal((await c.lstat(name)).size, big.length);
    assert.equal(await kind(c.writeFile(name, Buffer.from("x"), { create: true, overwrite: false })), "exists");

    await c.writeFile(join(work, "b"), Buffer.from("b"), { create: true, overwrite: true });
    assert.equal(await kind(c.rename(join(work, "b"), name, { overwrite: false })), "exists");
    await c.rename(join(work, "b"), name, { overwrite: true });
    assert.equal(readFileSync(name, "utf8"), "b");
    assert.deepEqual((await c.readdir(work)).map((e) => e.name), ["a b#1%é.bin"]);
    assert.equal(await kind(c.stat(join(work, "nope"))), "no-such-file");
    assert.equal(await kind(c.rmdir(work)), "failure", "a folder not empty");
    await c.remove(name);
    await c.rmdir(work);
    assert.equal(existsSync(work), false);
    c.close();
    await c.closed;
    assert.equal((await transport.ended).code, 0);
  } finally {
    sshd.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function kind(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "resolved";
  } catch (e) {
    assert.ok(e instanceof SftpError, String(e));
    return e.kind;
  }
}

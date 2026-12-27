// The extension's own tests inside a real VS Code (downloaded by @vscode/test-electron into .vscode-test/): the
// extension from this folder, the suite from dist-test/ (node build.mjs --tests first). HOSTX_VSCODE_VERSION picks
// the release (default: the manifest's floor, then "stable").
//
// The site is a copy of test/fixtures/site in a temporary folder (VS Code writes its caches under HOME). On a
// system with OpenSSH's server (/usr/sbin/sshd), the files' tests get a host of their own: an sshd of this run,
// as this user, on a free port of 127.0.0.1, its keys and configuration in the temporary folder, and the host
// files-1 in the list reached through it. ssh reads the user's own ~/.ssh/config, not HOME's, so an `ssh` first
// on the PATH adds `-F` with this run's configuration. HOSTX_EXPECT_SSHD=1 makes a missing sshd a failure.
import { runTests } from "@vscode/test-electron";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const floor = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).engines.vscode.replace(/^\^/, "");
const versions = process.env.HOSTX_VSCODE_VERSION ? [process.env.HOSTX_VSCODE_VERSION] : [floor, "stable"];
const SSHD = "/usr/sbin/sshd";

const tmp = mkdtempSync(join(tmpdir(), "hostx-vscode-"));
const site = join(tmp, "site");
cpSync(join(here, "fixtures", "site"), site, { recursive: true });
mkdirSync(join(tmp, "local"));
const workspace = join(tmp, "test.code-workspace");
writeFileSync(workspace, JSON.stringify({ folders: [{ path: join(tmp, "local") }] }));
const env = { HOSTX_CONFIG_DIR: site, HOME: join(site, "home") };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

async function listening(port, ms) {
  const until = Date.now() + ms;
  for (;;) {
    const ok = await new Promise((r) => {
      const c = connect(port, "127.0.0.1", () => (c.destroy(), r(true)));
      c.on("error", () => r(false));
    });
    if (ok) return;
    if (Date.now() > until) throw new Error(`hostx: start the test's sshd: nothing listens on ${port} after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

let sshd;
if (process.platform !== "win32" && existsSync(SSHD)) {
  const d = join(tmp, "sshd");
  const remote = join(tmp, "remote");
  mkdirSync(d);
  mkdirSync(remote);
  const port = await freePort();
  for (const k of ["host", "user"]) execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(d, k)]);
  writeFileSync(join(d, "authorized_keys"), readFileSync(join(d, "user.pub")));
  writeFileSync(join(d, "known_hosts"), `[127.0.0.1]:${port} ${readFileSync(join(d, "host.pub"), "utf8")}`);
  writeFileSync(join(d, "sshd_config"), [
    `Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${join(d, "host")}`, "PidFile none",
    `AuthorizedKeysFile ${join(d, "authorized_keys")}`, "StrictModes no", "UsePAM no",
    "PasswordAuthentication no", "KbdInteractiveAuthentication no", "Subsystem sftp internal-sftp", "LogLevel ERROR",
  ].join("\n") + "\n");
  const config = join(d, "ssh_config");
  writeFileSync(config, [
    "Host hostx-files-test", "  HostName 127.0.0.1", `  Port ${port}`, `  User ${userInfo().username}`,
    `  IdentityFile ${join(d, "user")}`, "  IdentitiesOnly yes", "  IdentityAgent none",
    `  UserKnownHostsFile ${join(d, "known_hosts")}`, "  GlobalKnownHostsFile /dev/null",
    "  StrictHostKeyChecking yes", "  LogLevel ERROR",
  ].join("\n") + "\n");
  const realSsh = execFileSync("sh", ["-c", "command -v ssh"], { encoding: "utf8" }).trim();
  const bin = join(tmp, "bin");
  mkdirSync(bin);
  // each start is a line in `count` (the host's name is the last word before the command): the suite counts them
  const count = join(tmp, "ssh-starts");
  writeFileSync(count, "");
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\necho "$*" >> ${count}\nexec ${realSsh} -F ${config} "$@"\n`);
  chmodSync(join(bin, "ssh"), 0o755);
  appendFileSync(join(site, "hosts.toml"), `\n[host.files-1]\ngroup = "files"\nvia = "ssh-config"\nssh_host = "hostx-files-test"\nfiles_root = "${remote}"\n`);
  const child = spawn(SSHD, ["-D", "-e", "-f", join(d, "sshd_config")], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  child.stderr.on("data", (b) => (err += b));
  sshd = child;
  await listening(port, 5000).catch((e) => {
    child.kill();
    throw new Error(`${e.message}: ${err}`);
  });
  Object.assign(env, { PATH: `${bin}${delimiter}${process.env.PATH}`, HOSTX_FILES_TEST_ROOT: remote, HOSTX_SSH_STARTS: count });
} else if (process.env.HOSTX_EXPECT_SSHD === "1") {
  throw new Error(`hostx: start the test's sshd: no ${SSHD}, and HOSTX_EXPECT_SSHD=1`);
} else {
  console.log(`hostx: no ${SSHD} here: the files' tests are not run`);
}

try {
  for (const version of versions) {
    console.log(`hostx: the suite in VS Code ${version}`);
    await runTests({
      version,
      extensionDevelopmentPath: root,
      extensionTestsPath: join(root, "dist-test", "suite.cjs"),
      extensionTestsEnv: env,
      launchArgs: [workspace, "--disable-extensions", "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes"],
    });
  }
} finally {
  sshd?.kill();
  rmSync(tmp, { recursive: true, force: true });
}

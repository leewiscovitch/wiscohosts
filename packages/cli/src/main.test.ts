import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer, connect, type AddressInfo, type Server } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run, type Io } from "./main.ts";
import { VERSION } from "./version.ts";

// The tests run from src/ or from the compiled copy in .build/: the package's folder is found by walking up.
function cliDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, "packages", "cli");
    if (existsSync(join(candidate, "test", "fixtures"))) return candidate;
    const up = dirname(dir);
    if (up === dir) throw new Error("packages/cli not found");
    dir = up;
  }
}

function fixture(name: string): string {
  return join(cliDir(), "test", "fixtures", name);
}

interface Seen {
  out: string[];
  err: string[];
  spawned: { argv: string[]; stdio: string }[];
  io: Io;
}

// A config folder and a home folder (for ~/.ssh/config); spawn is recorded and answers `code`.
function fakeIo(site: string, code = 0, signal?: AbortSignal): Seen {
  const seen: Seen = { out: [], err: [], spawned: [], io: undefined as unknown as Io };
  const dir = fixture(site);
  seen.io = {
    out: (s) => seen.out.push(s),
    err: (s) => seen.err.push(s),
    env: { HOSTX_CONFIG_DIR: join(dir, "config-or-here"), HOME: join(dir, "home"), USERPROFILE: join(dir, "home") },
    spawn: async (argv, stdio) => {
      seen.spawned.push({ argv, stdio });
      return code;
    },
    signal,
  };
  if (existsSync(join(dir, "hosts.toml"))) seen.io.env.HOSTX_CONFIG_DIR = dir;
  return seen;
}

test("check_ok_line", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["check"], s.io), 0);
  assert.deepEqual(s.out, ["ok: 3 hosts in 1 file; 1 more from ~/.ssh/config"]);
  assert.deepEqual(s.err, []);
});

test("check_prints_errors_and_exits_3", async () => {
  const s = fakeIo("bad");
  assert.equal(await run(["check"], s.io), 3);
  assert.equal(s.out.length, 0);
  assert.ok(s.err.length >= 1);
  for (const line of s.err) assert.match(line, /hosts\.toml: host\.web-1[^:]*: .+$/);
  assert.ok(s.err.some((l) => l.includes("colour")), s.err.join("\n"));
});

test("every_command_stops_on_list_errors", async () => {
  for (const argv of [["list"], ["ssh", "web-1"], ["sftp", "web-1"], ["cp", "web-1:/a", "."], ["tunnel", "web-1", "80"]]) {
    const s = fakeIo("bad");
    assert.equal(await run(argv, s.io), 3, argv.join(" "));
    assert.equal(s.spawned.length, 0);
    assert.ok(s.err.some((l) => l.includes("colour")));
  }
});

test("list_text_columns", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["list"], s.io), 0);
  assert.equal(s.out.length, 5);
  assert.match(s.out[0]!, /^NAME\s+GROUP\s+VIA\s+HAS$/);
  assert.match(s.out[2]!, /^db-1\s+data\s+direct\s+ssh rdp$/);
});

test("list_json_shape", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["list", "--json", "web"], s.io), 0);
  const got = JSON.parse(s.out.join("\n"));
  assert.deepEqual(Object.keys(got), ["hosts"]);
  assert.deepEqual(got.hosts, [
    { name: "web-1", group: "web", via: "direct", has: ["ssh"] },
    { name: "app-1", group: "web", via: "ssm", has: ["ssh"] },
  ]);
});

test("list_unknown_group_fails", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["list", "nope"], s.io), 1);
  assert.deepEqual(s.err, ["hostx: list the hosts: no group 'nope' (the groups: data, ssh, web)"]);
});

test("ssh_spawns_the_composed_argv", async () => {
  const s = fakeIo("ok", 7);
  assert.equal(await run(["ssh", "web-1"], s.io), 7);
  assert.deepEqual(s.spawned, [{ argv: ["ssh", "-p", "2222", "admin@web-1.example.test"], stdio: "inherit" }]);
});

test("ssh_to_a_host_of_the_ssh_config", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["ssh", "build-1"], s.io), 0);
  assert.deepEqual(s.spawned[0]!.argv, ["ssh", "build-1"]);
});

test("ssh_passes_a_command_after_dashes", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["ssh", "web-1", "--", "uname", "-a"], s.io), 0);
  assert.deepEqual(s.spawned[0]!.argv, ["ssh", "-p", "2222", "--", "admin@web-1.example.test", "uname", "-a"]);
  const t = fakeIo("ok");
  assert.equal(await run(["ssh", "web-1", "uptime"], t.io), 0);
  assert.deepEqual(t.spawned[0]!.argv, ["ssh", "-p", "2222", "--", "admin@web-1.example.test", "uptime"]);
});

test("unknown_host_names_the_nearest", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["ssh", "web1"], s.io), 1);
  assert.deepEqual(s.err, ["hostx: find the host: no host 'web1' (did you mean 'web-1'?)"]);
  const t = fakeIo("ok");
  assert.equal(await run(["ssh", "zzzzzz"], t.io), 1);
  assert.deepEqual(t.err, ["hostx: find the host: no host 'zzzzzz'"]);
  assert.equal(s.spawned.length + t.spawned.length, 0);
});

test("sftp_spawns_sftp", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["sftp", "web-1"], s.io), 0);
  assert.deepEqual(s.spawned, [{ argv: ["sftp", "-P", "2222", "--", "admin@web-1.example.test"], stdio: "inherit" }]);
  const t = fakeIo("ok");
  assert.equal(await run(["sftp", "web-1", "extra"], t.io), 2);
});

test("cp_copies_either_way", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["cp", "web-1:C:/logs/x.log", "./"], s.io), 0);
  assert.deepEqual(s.spawned[0]!.argv, ["scp", "-P", "2222", "--", "admin@web-1.example.test:C:/logs/x.log", "./"]);
  const t = fakeIo("ok");
  assert.equal(await run(["cp", "a.txt", "web-1:/tmp/"], t.io), 0);
  assert.deepEqual(t.spawned[0]!.argv, ["scp", "-P", "2222", "--", "a.txt", "admin@web-1.example.test:/tmp/"]);
  // A Windows drive letter is a local path, not a host.
  const u = fakeIo("ok");
  assert.equal(await run(["cp", "C:/x.log", "web-1:"], u.io), 0);
  assert.deepEqual(u.spawned[0]!.argv.slice(-2), ["C:/x.log", "admin@web-1.example.test:"]);
});

test("cp_needs_exactly_one_remote_side", async () => {
  for (const argv of [["cp", "a", "b"], ["cp", "web-1:/a", "db-1:/b"], ["cp", "web-1:/a"], ["cp", "a", "b", "c"]]) {
    const s = fakeIo("ok");
    assert.equal(await run(argv, s.io), 2, argv.join(" "));
    assert.equal(s.spawned.length, 0);
    assert.match(s.err[0]!, /^hostx: /);
  }
  const s = fakeIo("ok");
  assert.equal(await run(["cp", "a", "web1:/b"], s.io), 1);
  assert.deepEqual(s.err, ["hostx: find the host: no host 'web1' (did you mean 'web-1'?)"]);
});

test("first_run_without_a_list", async () => {
  const s = fakeIo("empty");
  assert.equal(await run(["check"], s.io), 0);
  assert.equal(s.out[0], "ok: 0 hosts in 0 files; 1 more from ~/.ssh/config");
  assert.ok(s.out.some((l) => l.includes(join("config-or-here", "hosts.toml"))), s.out.join("\n"));
  const t = fakeIo("empty");
  assert.equal(await run(["list"], t.io), 0);
  assert.ok(t.out.some((l) => /^build-1\s+ssh\s+ssh-config\s+ssh$/.test(l)), t.out.join("\n"));
  assert.ok(t.out.some((l) => l.includes(join("config-or-here", "hosts.toml"))));
  const u = fakeIo("empty");
  assert.equal(await run(["list", "--json"], u.io), 0);
  assert.equal(JSON.parse(u.out.join("\n")).hosts.length, 1);
});

test("usage_is_exit_2", async () => {
  for (const argv of [[], ["nope"], ["ssh"], ["tunnel", "web-1"], ["tunnel", "web-1", "x"], ["list", "--bogus"], ["check", "x"]]) {
    const s = fakeIo("ok");
    assert.equal(await run(argv, s.io), 2, argv.join(" "));
    assert.ok(s.err.length > 0);
    assert.equal(s.spawned.length, 0);
  }
});

test("help_and_version", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["help"], s.io), 0);
  assert.ok(s.out.join("\n").includes("hostx tunnel <host> <port>"));
  const t = fakeIo("ok");
  assert.equal(await run(["--version"], t.io), 0);
  assert.deepEqual(t.out, [`hostx ${VERSION}`]);
  const pkg = JSON.parse(readFileSync(join(cliDir(), "package.json"), "utf8"));
  assert.equal(VERSION, pkg.version);
});

test("a_missing_program_is_said", async () => {
  const s = fakeIo("ok");
  s.io.spawn = async () => {
    throw Object.assign(new Error("spawn ssh ENOENT"), { code: "ENOENT" });
  };
  assert.equal(await run(["ssh", "web-1"], s.io), 1);
  assert.deepEqual(s.err, ["hostx: run ssh: ssh is not on the PATH"]);
});

async function echoServer(): Promise<Server> {
  const server = createServer((c) => c.pipe(c));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return server;
}

// Waits for the tunnel's address line, sends a line through and reads it back.
async function throughTunnel(s: Seen): Promise<string> {
  for (let i = 0; i < 200 && s.out.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  const m = /^127\.0\.0\.1:(\d+)$/.exec(s.out[0] ?? "");
  assert.ok(m, `the tunnel's line: ${s.out.join("|")} ${s.err.join("|")}`);
  const sock = connect(Number(m[1]), "127.0.0.1");
  sock.write("hello\n");
  const got = await new Promise<string>((resolve, reject) => {
    sock.once("data", (d) => resolve(d.toString()));
    sock.once("error", reject);
  });
  sock.destroy();
  return got;
}

test("tunnel_tcp_pipes_and_stops_on_abort", async () => {
  const server = await echoServer();
  const port = (server.address() as AddressInfo).port;
  const ac = new AbortController();
  const s = fakeIo("ok", 0, ac.signal);
  const done = run(["tunnel", "db-1", String(port)], s.io);
  assert.equal(await throughTunnel(s), "hello\n");
  ac.abort();
  assert.equal(await done, 0);
  server.close();
});

test("tunnel_ssm_runs_aws_with_the_local_port", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["tunnel", "app-1", "3389", "--local", "40123"], s.io), 0);
  assert.deepEqual(s.out, ["127.0.0.1:40123"]);
  const aws = handedOver(s);
  assert.equal(aws.length, 1);
  assert.ok(aws[0]!.includes("portNumber=3389,localPortNumber=40123"), aws[0]!.join(" "));
  assert.equal(aws[0]![0], "aws");
});

test("tunnel_relay_runs_the_command_per_client", async () => {
  const server = await echoServer();
  const port = (server.address() as AddressInfo).port;
  const dir = mkdtempSync(join(tmpdir(), "hostx-relay-"));
  const script = join(dir, "relay.cjs");
  // A relay that is a plain TCP pipe: its stdin and stdout become the connection to {host}:{port}.
  writeFileSync(
    script,
    'const s = require("node:net").connect(Number(process.argv[3]), process.argv[2]);\n' +
      "process.stdin.pipe(s).pipe(process.stdout);\n",
  );
  writeFileSync(
    join(dir, "hosts.toml"),
    `[host.relay-1]\ngroup = "web"\nvia = "relay"\naddress = "127.0.0.1"\n` +
      `relay = ${JSON.stringify(`"${process.execPath}" "${script}" {host} {port}`)}\n`,
  );
  const ac = new AbortController();
  const s = fakeIo("ok", 0, ac.signal);
  s.io.env.HOSTX_CONFIG_DIR = dir;
  const done = run(["tunnel", "relay-1", String(port)], s.io);
  assert.equal(await throughTunnel(s), "hello\n");
  ac.abort();
  assert.equal(await done, 0);
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

// A store in memory and the answers `ask` gives, in order.
function credIo(answers: string[], entries: Record<string, string> = {}, available = true) {
  const s = fakeIo("creds");
  const m = new Map(Object.entries(entries));
  const asked: string[] = [];
  s.io.store = {
    kind: "Test Store",
    available: async () => available,
    get: async (n) => m.get(n),
    set: async (n, v) => void m.set(n, v),
    remove: async (n) => m.delete(n),
  };
  s.io.ask = async (q) => {
    asked.push(q);
    const a = answers.shift();
    if (a === undefined) throw new Error("cred: ask the password: no input");
    return a;
  };
  return { ...s, m, asked };
}

test("cred_set_stores_after_two_answers", async () => {
  const s = credIo(["pw 1", "pw 1"]);
  assert.equal(await run(["cred", "set", "domain-admin"], s.io), 0);
  assert.deepEqual(s.asked, ["Password of EXAMPLE\\svc-admin (domain-admin): ", "Again: "]);
  assert.equal(s.m.get("domain-admin"), "pw 1");
  assert.deepEqual(s.out, ["stored: domain-admin in Test Store"]);
  assert.ok(!s.out.join("\n").includes("pw 1"));
});

test("cred_set_refuses_a_mismatch", async () => {
  const s = credIo(["pw 1", "pw 2"], { "domain-admin": "old" });
  assert.equal(await run(["cred", "set", "domain-admin"], s.io), 1);
  assert.deepEqual(s.err, ["hostx: store the password of 'domain-admin': the two didn't match; nothing stored"]);
  assert.equal(s.m.get("domain-admin"), "old");
  for (const line of [...s.out, ...s.err]) assert.ok(!line.includes("pw 1") && !line.includes("pw 2"));
});

test("cred_set_refuses_what_it_cant_keep", async () => {
  const cases: [string[], string[], boolean, RegExp][] = [
    [["cred", "set", "db-local"], [], true, /its store is "prompt": nothing is kept for it$/],
    [["cred", "set", "nobody"], [], true, /no credential 'nobody' \(the credentials: db-local, domain-admin, from-tool\)$/],
    [["cred", "set", "domain-admin"], ["", ""], true, /it is empty; nothing stored$/],
    [["cred", "set", "domain-admin"], [], false, /no keychain on this machine \(store = "prompt" .*store = "command"/],
    [["cred", "set", "domain-admin"], ["only once"], true, /^hostx: ask the password: no input$/],
  ];
  for (const [argv, answers, available, line] of cases) {
    const s = credIo(answers, {}, available);
    assert.equal(await run(argv, s.io), 1, argv.join(" "));
    assert.equal(s.err.length, 1);
    assert.match(s.err[0]!, line);
    assert.equal(s.m.size, 0);
  }
});

test("cred_list_never_prints_a_secret", async () => {
  const s = credIo([], { "domain-admin": "s3cret-value" });
  assert.equal(await run(["cred", "list"], s.io), 0);
  assert.deepEqual(s.out, [
    "NAME          USER               STORE     STORED",
    "domain-admin  EXAMPLE\\svc-admin  keychain  yes",
    "db-local      dbadmin            prompt    -",
    "from-tool     deploy             command   -",
  ]);
  assert.ok(![...s.out, ...s.err].join("\n").includes("s3cret"));
  assert.equal(s.asked.length, 0);
});

test("cred_list_without_a_keychain_says_so", async () => {
  const s = credIo([], {}, false);
  assert.equal(await run(["cred", "list"], s.io), 0);
  assert.match(s.out[1]!, /^domain-admin .* keychain {2}-$/);
  assert.deepEqual(s.err, [`hostx: read the keychain: no keychain on this machine (store = "prompt" asks each time, store = "command" runs a password manager)`]);
});

test("cred_rm", async () => {
  const s = credIo([], { "domain-admin": "x", "gone-from-list": "y" });
  assert.equal(await run(["cred", "rm", "gone-from-list"], s.io), 0);
  assert.deepEqual(s.out, ["removed: gone-from-list from Test Store"]);
  assert.equal(await run(["cred", "rm", "gone-from-list"], s.io), 1);
  assert.deepEqual(s.err, ["hostx: remove the password of 'gone-from-list': none stored"]);
  assert.equal(await run(["cred", "rm", "-oX"], s.io), 1);
  assert.match(s.err[1]!, /not a credential's name$/);
  assert.equal(s.m.has("domain-admin"), true);
});

test("cred_usage", async () => {
  for (const argv of [["cred"], ["cred", "show"], ["cred", "set"], ["cred", "list", "x"], ["cred", "rm", "a", "b"]]) {
    const s = credIo([]);
    assert.equal(await run(argv, s.io), 2, argv.join(" "));
  }
});

const SHELL_ARGV = ["aws", "ssm", "start-session", "--target", "i-0123456789abcdef0", "--profile", "example", "--region", "eu-example-1"];

// The programs run with the terminal handed over (the checks of aws and the plugin run with pipes).
function handedOver(s: Seen): string[][] {
  return s.spawned.filter((x) => x.stdio === "inherit").map((x) => x.argv);
}

test("shell_argv", async () => {
  const s = fakeIo("ok");
  assert.equal(await run(["shell", "app-1"], s.io), 0);
  assert.deepEqual(handedOver(s), [SHELL_ARGV]);
  assert.deepEqual(s.err, []);
});

test("shell_refuses_other_ways", async () => {
  for (const name of ["web-1", "build-1"]) {
    const s = fakeIo("ok");
    assert.equal(await run(["shell", name], s.io), 2);
    assert.deepEqual(s.err, [`hostx: open a shell: '${name}' is not reached through SSM (use hostx ssh)`]);
    assert.equal(s.spawned.length, 0);
  }
  const u = fakeIo("ok");
  assert.equal(await run(["shell"], u.io), 2);
  assert.equal(await run(["shell", "app-1", "extra"], u.io), 2);
});

test("missing_plugin_message", async () => {
  for (const argv of [["shell", "app-1"], ["ssh", "app-1"], ["sftp", "app-1"], ["cp", "app-1:/a", "."], ["tunnel", "app-1", "22"]]) {
    const s = fakeIo("ok");
    const real = s.io.spawn;
    s.io.spawn = async (a, stdio) => {
      if (a[0] === "session-manager-plugin") throw Object.assign(new Error("spawn"), { code: "ENOENT" });
      return real(a, stdio);
    };
    assert.equal(await run(argv, s.io), 1, argv.join(" "));
    assert.equal(s.err.length, 1);
    assert.match(s.err[0]!, /^hostx: reach 'app-1' through SSM: the Session Manager plugin is not installed \(https:\/\/docs\.aws\.amazon\.com\/[^ ]+\)$/);
    assert.deepEqual(handedOver(s), [], argv.join(" "));
  }
  const noAws = fakeIo("ok", 0);
  noAws.io.spawn = async () => {
    throw Object.assign(new Error("spawn"), { code: "ENOENT" });
  };
  assert.equal(await run(["shell", "app-1"], noAws.io), 1);
  assert.match(noAws.err[0]!, /^hostx: reach 'app-1' through SSM: the AWS CLI is not installed \(https:\/\/docs\.aws\.amazon\.com\/[^ ]+\)$/);
  // Hosts not reached through SSM never ask for aws.
  const direct = fakeIo("ok");
  assert.equal(await run(["ssh", "web-1"], direct.io), 0);
  assert.equal(direct.spawned.length, 1);
});

test("aws_error_text_is_passed_on", async () => {
  // A sign-in that has lapsed, a denied call: aws says it on the terminal's stderr itself, and hostx adds nothing.
  const s = fakeIo("ok");
  s.io.spawn = async (argv, stdio) => {
    s.spawned.push({ argv, stdio });
    return stdio === "inherit" ? 255 : 0;
  };
  assert.equal(await run(["shell", "app-1"], s.io), 255);
  assert.deepEqual(handedOver(s), [SHELL_ARGV]);
  assert.deepEqual(s.err, []);
});

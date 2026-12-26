import { test } from "node:test";
import assert from "node:assert/strict";
import { portPlan, relayCommand, sftpPipe, sshCommand, ssmSshProxy, withLocalPort } from "./ways.ts";
import type { Host } from "./types.ts";

const base = { group: "web", source: "hosts.toml", credentials: [] };
const direct: Host = { ...base, name: "web-1", via: "direct", address: "web-1.example.test" };
const ssm: Host = {
  ...base, name: "web-2", via: "ssm", instance: "i-0123456789abcdef0", aws_profile: "example", aws_region: "eu-example-1",
};
const relay: Host = { ...base, name: "web-3", via: "relay", address: "web-3.example.test", relay: "jump-cmd --to {host}:{port}" };
const sshConfig: Host = { ...base, name: "build", via: "ssh-config", ssh_host: "build-1" };

const PROXY =
  "aws ssm start-session --target i-0123456789abcdef0 --document-name AWS-StartSSHSession " +
  "--parameters portNumber=%p --profile example --region eu-example-1";

test("direct_plain", () => {
  assert.deepEqual(sshCommand(direct, { program: "ssh" }).argv, ["ssh", "web-1.example.test"]);
});

test("direct_with_user_and_port", () => {
  const h = { ...direct, ssh_user: "admin", ssh_port: 2222 };
  assert.deepEqual(sshCommand(h, { program: "ssh" }).argv, ["ssh", "-p", "2222", "admin@web-1.example.test"]);
  assert.deepEqual(sshCommand({ ...h, ssh_port: 22 }, { program: "ssh" }).argv, ["ssh", "admin@web-1.example.test"]);
});

test("ssm_proxy", () => {
  assert.equal(ssmSshProxy(ssm), PROXY);
});

test("ssm_ssh", () => {
  assert.deepEqual(sshCommand({ ...ssm, ssh_user: "Administrator" }, { program: "ssh" }).argv, [
    "ssh", "-o", `ProxyCommand=${PROXY}`, "-o", "HostKeyAlias=hostx-web-2", "Administrator@web-2",
  ]);
});

test("relay_ssh", () => {
  assert.deepEqual(sshCommand(relay, { program: "ssh" }).argv, [
    "ssh", "-o", "ProxyCommand=jump-cmd --to web-3.example.test:22", "-o", "HostKeyAlias=hostx-web-3", "web-3",
  ]);
});

test("relay_percent_is_not_an_ssh_token", () => {
  const h = { ...relay, relay: "cmd --fmt 100% {host} {port}" };
  assert.equal(sshCommand(h, { program: "ssh" }).argv[2], "ProxyCommand=cmd --fmt 100%% web-3.example.test 22");
});

test("ssh_config_adds_nothing", () => {
  assert.deepEqual(sshCommand({ ...sshConfig, ssh_user: "x", ssh_port: 2222 }, { program: "ssh" }).argv, [
    "ssh", "build-1",
  ]);
});

test("remote_command_comes_after_two_dashes", () => {
  assert.deepEqual(sshCommand(direct, { program: "ssh", rest: ["uname", "-a"] }).argv, [
    "ssh", "--", "web-1.example.test", "uname", "-a",
  ]);
  assert.deepEqual(sshCommand(sshConfig, { program: "ssh", rest: ["-oProxyCommand=x"] }).argv, [
    "ssh", "--", "build-1", "-oProxyCommand=x",
  ]);
});

test("scp_and_sftp_use_capital_P_for_the_port", () => {
  const h = { ...direct, ssh_user: "admin", ssh_port: 2222 };
  assert.deepEqual(sshCommand(h, { program: "sftp" }).argv, ["sftp", "-P", "2222", "--", "admin@web-1.example.test"]);
  assert.deepEqual(sshCommand(h, { program: "scp", rest: ["./a.txt", ":/tmp/a.txt"] }).argv, [
    "scp", "-P", "2222", "--", "./a.txt", "admin@web-1.example.test:/tmp/a.txt",
  ]);
});

test("sftp_takes_no_extra_arguments", () => {
  assert.throws(() => sshCommand(direct, { program: "sftp", rest: ["x"] }), {
    message: "ways: build the sftp command: sftp takes no arguments after the host",
  });
});

test("relay_command_fills_host_and_port", () => {
  assert.equal(relayCommand(relay, 3389), "jump-cmd --to web-3.example.test:3389");
  assert.equal(relayCommand({ ...relay, address: undefined }, 22), "jump-cmd --to web-3:22");
});

test("relay_values_are_not_shell", () => {
  for (const address of ["a;touch x", "a b", "$(x)", "-oX", "a|b"]) {
    assert.throws(() => relayCommand({ ...relay, address }, 22), {
      message: "ways: fill the relay: the address is not a host name",
    });
  }
  for (const port of [0, 70000, 1.5, NaN]) {
    assert.throws(() => relayCommand(relay, port), { message: "ways: fill the relay: the port is not a port" });
  }
});

test("port_plan_direct_is_tcp", () => {
  assert.deepEqual(portPlan(direct, 3389), { kind: "tcp", host: "web-1.example.test", port: 3389 });
});

test("port_plan_relay_is_its_command", () => {
  assert.deepEqual(portPlan(relay, 3389), { kind: "command", command: "jump-cmd --to web-3.example.test:3389" });
});

test("port_plan_ssh_config_is_ssh_w", () => {
  assert.deepEqual(portPlan(sshConfig, 3389), { kind: "command", command: "ssh -W localhost:3389 build-1" });
});

test("port_plan_ssm_is_a_forward", () => {
  const plan = portPlan(ssm, 3389);
  assert.deepEqual(plan, {
    kind: "ssm-forward",
    argv: [
      "aws", "ssm", "start-session", "--target", "i-0123456789abcdef0",
      "--document-name", "AWS-StartPortForwardingSession",
      "--parameters", "portNumber=3389,localPortNumber={local}",
      "--profile", "example", "--region", "eu-example-1",
    ],
  });
  const filled = withLocalPort(plan, 50123);
  assert.ok(filled.kind === "ssm-forward" && filled.argv.includes("portNumber=3389,localPortNumber=50123"));
});

test("a_missing_value_throws", () => {
  assert.throws(() => sshCommand({ ...direct, address: undefined }, { program: "ssh" }), {
    message: "ways: build the ssh command: web-1 has no address",
  });
  assert.throws(() => ssmSshProxy({ ...ssm, instance: "i-1; x" }), {
    message: "ways: build the ssm proxy: web-2's instance is not an instance id",
  });
});

test("sftp_pipe_has_batch_mode_and_the_subsystem", () => {
  const tail = ["-o", "BatchMode=yes", "-s"];
  assert.deepEqual(sftpPipe({ ...direct, ssh_user: "admin", ssh_port: 2222 }).argv, [
    "ssh", "-p", "2222", ...tail, "--", "admin@web-1.example.test", "sftp",
  ]);
  assert.deepEqual(sftpPipe(ssm).argv, [
    "ssh", "-o", `ProxyCommand=${PROXY}`, "-o", "HostKeyAlias=hostx-web-2", ...tail, "--", "web-2", "sftp",
  ]);
  assert.deepEqual(sftpPipe(relay).argv, [
    "ssh", "-o", "ProxyCommand=jump-cmd --to web-3.example.test:22", "-o", "HostKeyAlias=hostx-web-3", ...tail,
    "--", "web-3", "sftp",
  ]);
  assert.deepEqual(sftpPipe(sshConfig).argv, ["ssh", ...tail, "--", "build-1", "sftp"]);
});

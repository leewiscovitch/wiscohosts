import { test } from "node:test";
import assert from "node:assert/strict";
import { awsAvailable, ec2PasswordCommand, ssmShellCommand } from "./aws.ts";
import type { Host } from "./types.ts";

function ssmHost(extra: Partial<Host> = {}): Host {
  return {
    name: "app-1",
    group: "web",
    via: "ssm",
    source: "hosts.toml",
    instance: "i-0123456789abcdef0",
    aws_profile: "example",
    aws_region: "eu-example-1",
    credentials: [],
    ...extra,
  };
}

test("shell_argv", () => {
  assert.deepEqual(ssmShellCommand(ssmHost()), [
    "aws", "ssm", "start-session", "--target", "i-0123456789abcdef0", "--profile", "example", "--region", "eu-example-1",
  ]);
  assert.throws(() => ssmShellCommand(ssmHost({ aws_profile: "--debug" })), /aws_profile is not a plain name/);
  assert.throws(() => ssmShellCommand(ssmHost({ instance: undefined })), /app-1 has no instance/);
});

test("aws_available_asks_each_program_once", async () => {
  const asked: string[][] = [];
  const all = await awsAvailable(async (argv) => (asked.push(argv), 0));
  assert.deepEqual(all, { aws: true, plugin: true });
  assert.deepEqual(asked.sort(), [["aws", "--version"], ["session-manager-plugin", "--version"]]);

  const noPlugin = await awsAvailable(async (argv) => {
    if (argv[0] === "session-manager-plugin") throw Object.assign(new Error("spawn"), { code: "ENOENT" });
    return 0;
  });
  assert.deepEqual(noPlugin, { aws: true, plugin: false });

  const broken = await awsAvailable(async (argv) => (argv[0] === "aws" ? 127 : 0));
  assert.deepEqual(broken, { aws: false, plugin: true });
});

test("ec2_password_argv", () => {
  assert.deepEqual(ec2PasswordCommand(ssmHost(), "~/keys/example.pem", "/home/u"), [
    "aws", "ec2", "get-password-data", "--instance-id", "i-0123456789abcdef0",
    "--priv-launch-key", "/home/u/keys/example.pem",
    "--profile", "example", "--region", "eu-example-1", "--output", "json",
  ]);
  // A direct host in AWS has the same keys; a host without them can't have AWS's password.
  assert.equal(ec2PasswordCommand(ssmHost({ via: "direct", address: "web-1.example.test" }), "/k.pem", "/h")[6], "/k.pem");
  assert.throws(() => ec2PasswordCommand(ssmHost({ aws_region: undefined }), "/k.pem", "/h"), /app-1 has no aws_region/);
});

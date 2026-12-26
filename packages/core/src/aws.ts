import { INSTANCE, NAME, REGION } from "./list.ts";
import type { Host } from "./types.ts";

// AWS is reached only through the user's own `aws` command and its Session Manager plugin, with the host's
// profile and region. The tool holds no AWS key; a sign-in AWS wants is AWS's to say, on the terminal.

export const AWS_CLI_DOCS = "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html";
export const SSM_PLUGIN_DOCS =
  "https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html";

// Runs a program with no terminal and resolves with its exit code; rejects when it can't start (ENOENT).
export type Probe = (argv: string[]) => Promise<number>;

async function answers(probe: Probe, argv: string[]): Promise<boolean> {
  try {
    return (await probe(argv)) === 0;
  } catch {
    return false;
  }
}

// Whether `aws` and `session-manager-plugin` are there and start; asked side by side.
export async function awsAvailable(probe: Probe): Promise<{ aws: boolean; plugin: boolean }> {
  const [aws, plugin] = await Promise.all([
    answers(probe, ["aws", "--version"]),
    answers(probe, ["session-manager-plugin", "--version"]),
  ]);
  return { aws, plugin };
}

function need(host: Host, key: "instance" | "aws_profile" | "aws_region", re: RegExp, what: string, op: string): string {
  const v = host[key];
  if (v === undefined) throw new Error(`ways: ${op}: ${host.name} has no ${key}`);
  if (typeof v !== "string" || !re.test(v)) throw new Error(`ways: ${op}: ${host.name}'s ${key} is not ${what}`);
  return v;
}

function target(host: Host, op: string): { instance: string; profile: string; region: string } {
  return {
    instance: need(host, "instance", INSTANCE, "an instance id", op),
    profile: need(host, "aws_profile", NAME, "a plain name", op),
    region: need(host, "aws_region", REGION, "a region name", op),
  };
}

// SSM's own shell (PowerShell on Windows, sh on Linux): no SSH server needed on the host.
export function ssmShellCommand(host: Host): string[] {
  const t = target(host, "open a shell");
  return ["aws", "ssm", "start-session", "--target", t.instance, "--profile", t.profile, "--region", t.region];
}

// AWS's Windows password for the instance, decrypted by aws with the key pair's file; the answer is JSON on
// stdout. A leading `~/` in the file's path is the home folder.
export function ec2PasswordCommand(host: Host, keyFile: string, home: string): string[] {
  const t = target(host, "read the instance's password");
  const file = /^~[/\\]/.test(keyFile) ? `${home.replace(/[/\\]+$/, "")}/${keyFile.slice(2)}` : keyFile;
  return [
    "aws", "ec2", "get-password-data", "--instance-id", t.instance, "--priv-launch-key", file,
    "--profile", t.profile, "--region", t.region, "--output", "json",
  ];
}

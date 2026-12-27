---
summary: a host reached through AWS SSM: what the laptop needs, what the instance needs, the list's lines, what hostx runs
status: current
---

# AWS Systems Manager (SSM)

A host with `via = "ssm"` is reached through AWS Session Manager: no inbound port on the instance, no address. hostx
runs the user's own `aws` command with the host's profile and region; it holds no AWS key and keeps no session.

## In the list

```toml
[host.app-1]
group = "web"
via = "ssm"
instance = "i-0123456789abcdef0"
aws_profile = "example"        # a profile of the laptop's ~/.aws/config
aws_region = "eu-example-1"
ssh_user = "Administrator"     # for hostx ssh, sftp, cp, once the host has an SSH server
```

## What the laptop needs

- **The AWS CLI, version 2:** [Installing the AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html).
- **The Session Manager plugin** (`session-manager-plugin`):
  [Install the Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html).
  hostx asks both for `--version` before it uses SSM; one missing is said with its page's address.
- **A profile that may start sessions** on the instance: `ssm:StartSession` on the instance and on the documents
  below, `ssm:TerminateSession` and `ssm:ResumeSession` on its own sessions; for `store = "ec2"` also
  `ec2:GetPasswordData`. A profile signed in through IAM Identity Center (SSO) that has lapsed fails with AWS's own
  message; run `aws sso login --profile <profile>` and try again.
  [Control user session access](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-getting-started-restrict-access.html).
- For `hostx ssh`, `sftp`, `cp`: the system's OpenSSH client, and a key the host accepts.
- **The laptop's clock right** (within about 5 minutes): AWS refuses a request signed at a wrong time. `aws`
  alone says `Signature not yet current` (or `Signature expired`); through ssh's `ProxyCommand` it shows only as
  `An error occurred (403) when calling the StartSession operation: Server authentication failed`. On Windows the
  time service must run (`Start-Service W32Time; w32tm /resync /force`, as an administrator).
- For the VS Code extension's files: an SSH agent that holds the key (the files can't ask for a passphrase), and
  the host's key already known (taken once in a terminal, `hostx ssh <host>`).

## What the instance needs

- **The SSM Agent**, running. It is on AWS's Windows Server images and on Amazon Linux:
  [Working with SSM Agent](https://docs.aws.amazon.com/systems-manager/latest/userguide/ssm-agent.html).
- **An instance profile** with the managed policy `AmazonSSMManagedInstanceCore` (or an account set up for
  Default Host Management):
  [Configure instance permissions](https://docs.aws.amazon.com/systems-manager/latest/userguide/setup-instance-permissions.html).
- **A way out on HTTPS** to the region's `ssm`, `ssmmessages` and `ec2messages` endpoints (the internet, a NAT, or
  VPC endpoints). **No inbound rule** is needed for any of hostx's ways.
- For `hostx ssh`, `sftp`, `cp`: an SSH server on the instance (on Windows: the OpenSSH Server capability, and for an
  administrator the key in `C:\ProgramData\ssh\administrators_authorized_keys`).
- For `store = "ec2"`: the instance launched with a key pair, and that key pair's private file on the laptop
  (`key_file`). AWS has the password a few minutes after the first start.

## What hostx runs

| Command | What runs |
|---|---|
| `hostx shell <host>` | `aws ssm start-session --target <instance> --profile <p> --region <r>`: SSM's own shell (PowerShell on Windows), no SSH server needed |
| `hostx ssh`, `sftp`, `cp` | the system's `ssh`, `sftp`, `scp` with `-o ProxyCommand=aws ssm start-session --target <instance> --document-name AWS-StartSSHSession --parameters portNumber=%p --profile <p> --region <r>` and `-o HostKeyAlias=hostx-<name>` |
| `hostx tunnel <host> <port>` | `aws ssm start-session --target <instance> --document-name AWS-StartPortForwardingSession --parameters portNumber=<port>,localPortNumber=<free port> ...`; the line `127.0.0.1:<free port>` first |
| a password with `store = "ec2"` | `aws ec2 get-password-data --instance-id <instance> --priv-launch-key <key_file> --profile <p> --region <r> --output json`; the password stays in memory |

aws gets the terminal (and its stderr stays the terminal's), so what AWS says reaches the user unchanged, and its
exit code is hostx's. [Start a session](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html).

How each was seen against a real instance: `proofs.md` "6".

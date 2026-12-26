---
summary: the design's proofs ("To prove first"), each as run: what, where, what was seen
status: current
---

# Proofs

One section per proof of `design.md` "To prove first", by its number: what was run, on which system, what was
seen, and what the code does because of it. A proof not run yet says so.

## 1. The keychain from Node with no compiled module

**The answer:** yes on each system, through a program the system already has; the secret goes on that program's
stdin and comes back on its stdout, never in an argument. No DPAPI file is needed (the design's fallback).

| System | How | Seen |
|---|---|---|
| Windows 11, desktop session | Windows PowerShell 5.1, `Add-Type` with advapi32's `CredWriteW`, `CredReadW`, `CredDeleteW` (the script of `cred/windows.ts`, as `-EncodedCommand`, the request on stdin) | probe 0; read of a missing entry 3 (not found); set 0; read 0, the secret back as written, a non-ASCII letter in it; remove 0; read 3; remove again 3. Run inside the user's desktop session by a one-off scheduled task (interactive logon, `conhost --headless`), then the task removed |
| Windows 11, key-based SSH logon | the same script over `ssh` | every call `ERROR_NO_SUCH_LOGON_SESSION` (1312), exit 4: such a logon has no credentials, so no vault. `available()` is false there and the command says to use `prompt` or `command`. DPAPI (`ProtectedData`, `ConvertFrom-SecureString`) did work in that logon, but a second store for one rare case is not worth it |
| Windows | PowerShell's language mode in that logon | `FullLanguage`; a machine in Constrained Language Mode would refuse `Add-Type`: not seen, and then `available()` is false (the probe fails) |
| Linux, headless (no session bus, no `secret-tool`) | `hostx cred set`, `cred list` from the bundle | `hostx: store the password of '<name>': no keychain on this machine (store = "prompt" asks each time, store = "command" runs a password manager)`, exit 1; `cred list` shows `-` and the same cause once on stderr |
| Linux with a Secret Service | `secret-tool store` (the secret on stdin), `lookup`, `clear` | CI's Ubuntu runner, GNOME Keyring in a D-Bus session of its own: passed (below) |
| macOS | `security -i` with `add-generic-password -X <hex>` on stdin; `find-generic-password -g`; `delete-generic-password` | CI's macOS runner: passed (below) |
| Windows, from Node | `spawn("powershell.exe", ...)` with the request on stdin | CI's Windows runner: passed (below) |

The round trip on CI is the test `set_get_remove_round_trip` against the runner's real store (set, read, replace,
remove, read again). On Linux and macOS it runs with `HOSTX_EXPECT_KEYCHAIN=1`, which turns its skip into a
failure.

CI on `6ef967e` (Node 22 and 24 each): Ubuntu passed it in the GNOME Keyring step (and skipped it, rightly, in
the plain test run: no session bus); Windows ran it in the plain test run (the runner's logon has a vault) and passed,
so Node's `spawn` of the PowerShell script with the request on stdin works; macOS ran and passed it against the
login keychain. The first macOS run (`da11912`) failed it: `security find-generic-password -w` printed a non-ASCII
secret as bare hex, which a hex-looking password can't be told from; `get` now reads `-g`'s `password:` line,
which is either `"<text>"` or `0x<hex>`.

Not run: a Mac by hand (none at hand; CI's runner only); Node itself on the Windows laptop (no Node there; the
extension runs the CLI with VS Code's Node, which is proof 2's, in 0.2).

## 6. SSM

**The answer, from a Linux laptop:** every way works against a Windows Server 2022 instance (`t3.small`, the SSM
Agent and `AmazonSSMManagedInstanceCore`, **no inbound rule**), run 2026-12-26 from the bundle with a list outside
any repository (`via = "ssm"`, `instance = "i-0123456789abcdef0"`, a profile and a region). aws-cli 2.41,
session-manager-plugin 1.2.896, OpenSSH 10.2.

| What | Seen |
|---|---|
| `hostx shell <host>` | SSM's own Windows PowerShell 5.1, as `ssm-user` (an administrator); commands typed and answered; `exit` ended the session and hostx with 0 |
| `hostx ssh <host> -- <command>` | through `AWS-StartSSHSession`, as the list's `ssh_user`; PowerShell as the SSH server's shell; about 10 s per connection, most of it SSM's session set-up; exit 0. The host key is stored under `HostKeyAlias=hostx-<name>` |
| `hostx cp` both ways | 20 MB of random bytes up in 37 s and back in 54 s (about 0.5 and 0.4 MB/s through SSM); the same SHA-256; the remote side as `<host>:C:/Users/<user>/<file>` |
| `hostx sftp <host>` | starts in the user's folder, shown as `/C:/Users/<user>`; `ls`, `rm` work on drive-letter paths |
| `hostx tunnel <host> 3389` | `127.0.0.1:<free port>` printed first, then the plugin's own lines; an RDP connection request through it got the server's X.224 Connection Confirm (NLA offered). Ended by a signal to the process group (as Ctrl+C is in a terminal): no `aws` or plugin process left |
| `store = "ec2"` | `secretFor` through `aws ec2 get-password-data --priv-launch-key` with the key pair's file (RSA, PEM form): the password, 32 characters, in about 5 s, kept in memory |
| A profile that doesn't exist | aws's own `The config profile (...) could not be found`, exit 255, passed on unchanged |

**What the instance needed for `ssh`, `sftp`, `cp`** (0.4's `ready` script's first draft; here run by the
instance's first-boot user data, as an administrator, with the capability's full name):

```powershell
Get-WindowsCapability -Online -Name 'OpenSSH.Server*' | Add-WindowsCapability -Online   # Windows Update: minutes
$keys = 'C:\ProgramData\ssh\administrators_authorized_keys'
Set-Content -Path $keys -Value @('<the public key>')
icacls.exe $keys /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F'
New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -PropertyType String -Force `
  -Value 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
Set-Service -Name sshd -StartupType Automatic
Start-Service -Name sshd
```

SSM's tunnel arrives from the agent on the instance itself, so Windows' firewall rule for port 22 is not needed
for it (the capability adds one; `ready_firewall = "none"` would remove it: 0.4's).

Not run yet: the Windows laptop's side (the plugin as a child of hostx, its console window, how it ends on Ctrl+C,
the `ProxyCommand`'s quoting under Windows' OpenSSH): 0.1's run on Windows. The plugin's lines on a tunnel
(`Starting session...`, `Waiting for connections...`) go to stdout after hostx's own line; a front reading the
port takes the first line only.

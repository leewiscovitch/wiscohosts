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

Not run yet: it needs a Windows instance with the SSM Agent and its role (plan task T7's second half), and the
Windows laptop's side (the plugin as a child, its console window, how it ends, the `ProxyCommand`'s quoting) comes
with 0.1's run on Windows. What hostx runs for each command is in `ssm.md`; the tests hold its argv.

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

## 2. The bundled CLI with VS Code's Node

**The answer, first half (2026-12-26):** yes. VS Code's own program runs the bundle as Node, on Windows, with
`ELECTRON_RUN_AS_NODE=1`: no Node installed is needed.

Run over `ssh` on a Windows 11 laptop, with a **portable VS Code** of its own (the official zip, 1.151.1, its
SHA-256 checked against the update service's, unpacked with a `data` folder beside `Code.exe`, so it shares no
settings or extensions with the user's own VS Code), against 0.1's bundle as installed there (built from
`a36e462`, before the version was set, so it says `0.0.0`):

| Line (`ELECTRON_RUN_AS_NODE=1`) | Seen |
|---|---|
| `Code.exe -p "process.versions.node"` | `24.22.3`, exit 0 |
| `Code.exe hostx.cjs --version` | `hostx 0.0.0`, exit 0 |
| `Code.exe hostx.cjs list` | the list (a host of the file and one of `~/.ssh/config`), exit 0 |

`Code.exe` is a Windows program with no console of its own: PowerShell doesn't wait for it when it's started
bare (the exit code is empty and the output arrives later); `Start-Process -Wait -NoNewWindow` with the output
redirected does wait. Node's `spawn` waits either way, so the extension is not touched by it.

**The floor:** VS Code 1.101 (May 2025) is the first release on Node 22 (its release notes: "the Electron 35
update ... comes with Chromium 134.0.6998.205 and Node.js 22.15.1"); 1.100 is on Electron 34 (Node 20). So
`engines.vscode` is `^1.101.0` and `@types/vscode` is pinned to `1.101.0`. The extension's suite runs in 1.101.0
and in stable.

**The CLI's children** get the environment without `ELECTRON_RUN_AS_NODE` (`childEnv`), so a password manager or
any Electron program it starts runs as itself.

**Second half, first try (2026-12-26, by hand in the portable VS Code, the `.vsix` from CI on `13054ba`):
the terminal stays blank.** "Open terminal" on a host started `Code.exe hostx.cjs ssh <host>` as the terminal's
process, and that started `ssh.exe`. The connection was made (the host showed the session, and the agent's prompt
was answered), but nothing reached the terminal and nothing typed reached ssh. The processes as read on the laptop:
`ssh.exe` (parent: the `Code.exe` running `hostx.cjs`) had a `conhost.exe 0x4` of its own: `Code.exe` is a
Windows program with no console, so it has none to hand down, and Windows gave the console program below it a new
console, hidden (on another start, with Windows Terminal as the default console host, it opened as a Windows
Terminal window instead). Closing the VS Code terminal ended `Code.exe` and its `ssh.exe` together: nothing left.

On Linux this doesn't happen (`code` under VS Code's pty has the pty as its terminal; the suite passes there), and
running the CLI as a child with pipes works on Windows too (`--version`, `list` above).

**What the code does because of it** (Lee's yes, 2026-12-26): the terminal's process is the system's `ssh` itself
(`aws` for SSM's shell), with the command line the core composes, as `hostx ssh` and `hostx shell` would run it
(`packages/extension/src/terminal.ts`). The bundled CLI stays for what runs with no terminal. Not taken: the
design's fallback (Node's single-file executable in the `.vsix`, about 35 MB and a Windows-only build) for the same
problem.

**Second half, again, with `bc962f2`'s `.vsix` (2026-12-26 ~05:00 UTC): yes, on a Windows 11 Pro test guest**
(26H2, build 26300.9974), driven by the agent: a portable VS Code 1.151.1 of its own, the `.vsix` from CI; the host
was the guest itself through a throwaway OpenSSH (the official Win32-OpenSSH zip 10.4.0.0p1, SHA-256 checked, run
as a plain process on `127.0.0.1:2222` with keys of its own: no Windows capability, no service, removed after;
the remote shell `cmd`). Keys and clicks were sent in the signed-in user's session (a scheduled task as that user,
`SendKeys` once VS Code's window was the foreground one), screenshots taken there.

| Step | Seen |
|---|---|
| "Hosts: Open terminal", the host | a terminal `hostx: <host>` with the remote shell's prompt at once; the process `ssh.exe -p 2222 <user>@127.0.0.1`, its parent VS Code's terminal host (`Code.exe --type=utility ... NodeService`), **no console of its own** |
| `hostname` | the guest's name |
| a 120-echo `ping`, Ctrl+C after about 3 s | stopped after 4 replies (`Control-C`, `^C`), the session still there: the next command ran |
| the width (`$Host.UI.RawUI.WindowSize.Width`; `tput cols` on a Unix shell) | 116; after the side bar closed and the panel grew wider, 158: the resize reaches the far side |
| the bin icon | the terminal gone; no `ssh.exe` left, no session left on the server |

**By hand on the laptop** (2026-12-26, the same `.vsix`, VS Code quit and started first, against a Linux host over
the VPN, the agent's prompt answered): "worked fine": the terminal, `hostname`, `sleep 30` and Ctrl+C, `tput cols`
after widening, the bin icon; read over `ssh` after: no `ssh.exe` of a terminal left, no `Code.exe` running
`hostx.cjs`.

**Proof 2 is done:** the bundled CLI runs under VS Code's Node as a child; the terminal runs the system's `ssh`.

## 3. SFTP over `ssh -s sftp`'s pipes

**The answer (2026-12-26): yes.** SFTP version 3 over the stdin and stdout of the system's `ssh -o BatchMode=yes
-s -- <host> sftp` carries everything the files need, against Windows' OpenSSH Server, byte for byte. The client
is our own (`packages/core/src/sftp/`, no dependency): the plan's call, and nothing seen here asks for a library.

Run from a Linux machine (OpenSSH 10.2p1) against a Windows 11 laptop's OpenSSH Server (`OpenSSH_9.5p2 for
Windows`, its `sshd.exe`'s product version; `Subsystem sftp sftp-server.exe`), over the house's Wi-Fi, by a
throwaway spike of about 150 lines (INIT, REALPATH, OPENDIR/READDIR, OPEN/READ/WRITE/CLOSE, STAT, MKDIR, RENAME,
the extension), in a test folder `C:\tech\hostx-proof` made for it and removed after.

| What | Seen | What the code does because of it |
|---|---|---|
| VERSION | `3`, with `posix-rename@openssh.com` 1, `statvfs@openssh.com` 2, `hardlink@openssh.com` 1, `fsync@openssh.com` 1, `lsetstat@openssh.com` 1, `limits@openssh.com` 1, `expand-path@openssh.com` 1, `copy-data` 1, `home-directory` 1 | the extensions are kept (`extensions`); a rename with overwrite uses `posix-rename@openssh.com` |
| `realpath(".")` | `/C:/Users/<user>`: forward slashes, a slash before the drive | paths go to the server as given; the URI's path is the server's (`/C:/...`) |
| `realpath("C:/tech")`, `realpath("/C:/tech")` | both `/C:/tech` | the one form is `/C:/...` |
| a folder's listing | 9 entries in one answer, **no `.` and `..`** (Linux's server sends them); folders `40707`, files `100607` in the permissions (the type bits are right, the rest is made up); `uid`/`gid` 0; the long name `drwx****** 1 - - ...` | `.` and `..` dropped whatever the server; folder and link from the type bits; the long name not read |
| a name with a space, `#`, `%` and `é` | written, listed and read back as the same UTF-8 | names go as UTF-8 bytes, untouched |
| 200 MiB of random bytes, up and back | up 6.3 s (32 MiB/s), down 7.1 s (28 MiB/s), the same SHA-256; a 20 MiB run before it 1.0 s each way | pieces of 32 KiB, 16 asked at once |
| a folder made again, a file opened with `EXCL` that is there, a RENAME onto a file that is there, RMDIR of a full folder | each a plain `SSH_FX_FAILURE` (4), "Failure": no code says "it is there" | a FAILURE on a path that turns out to be there (an `lstat` after) is the kind `exists`; a full folder stays `failure` |
| `posix-rename@openssh.com` onto a file that is there | `OK`, the target replaced | used for a rename with overwrite |
| REMOVE of a folder | `SSH_FX_PERMISSION_DENIED` (3) | the files' provider uses RMDIR for a folder (T5) |
| OPENDIR of a file | `SSH_FX_BAD_MESSAGE` (5) | mapped to `failure` |
| a path through a missing folder (`hostx-proof/d1/../z.txt`) | written as `hostx-proof/z.txt`: Windows folds the `..` first | nothing: the provider builds paths without `..` (T5) |
| **a dropped connection**: `ssh` killed (SIGTERM) a quarter into a 200 MiB upload | its stdout ended, every request waiting failed at once (the spike's own pending writes then had nobody waiting for them: an unhandled rejection), `ssh` exited 255, its stderr only the post-quantum warning; on the laptop the file stayed at 52,428,800 bytes (the pieces that had arrived), and no `sftp-server.exe` was left | when the output ends, every request waiting rejects with `connection-lost` and `closed` settles; a transfer waits for all its own pieces before it rejects (no rejection left unhandled); every later call fails at once. The short file is what the plan says a dropped save leaves |
| ssh's stderr | three `** WARNING` lines about the key exchange on every connection to this server | the message on an end is ssh's last line that is not a `**` banner |

Left on the laptop after: nothing (`C:\tech\hostx-proof` gone, no `sftp-server.exe`, read over ssh).

**In the tests:** `packets.test.ts` (the codec against bytes written out from the draft), `client.test.ts` (a
small server in memory: 5,000 names in answers of 100, pieces answered in reverse, short answers, cancel, a drop
in the middle of a write, the status codes, rename with and without the extension, a timeout), `sshd.test.ts`
(an sshd of the test's own as the test's user: every method and 20 MiB; CI's Ubuntu leg with
`HOSTX_EXPECT_SSHD=1`, so it can't pass by being skipped).

## 4. The webview

### In a browser (plan 0.3 T3, 2026-12-27)

**The answer so far: yes, as far as a browser can show it.** The desktop's page (`packages/extension/src/desktop/
page/`: IronRDP's web component 0.12.1 with its RDP backend 0.9.0, a bar, one module that differs by place)
runs as a plain page in a headless Chromium (Chrome for Testing 159) on a Linux machine, under the tab's content
policy, against a Windows 11 guest reached through two SSH hops (a relay), the proxy (`startProxy` with
`openPort`) between them. The rig is `packages/extension/test/rig/`: `serve.mjs` serves the built page and starts
a proxy per connection for a host of the machine's own list; `live.mjs` drives the browser over Chrome's DevTools
protocol (`ws`, no browser library) with real key events (`keyDown`/`keyUp`, Shift held down) and prints one line
per check. It runs only when asked, `HOSTX_LIVE_HOST=<host> pnpm --filter hostx test:desktop-live`, never in CI.
Three runs; the third passed every check (the first two found the last two rows' changes).

| What | Seen | What the code does because of it |
|---|---|---|
| connect, the guest's account given once through the component's credentials callback | connected in 1.3 to 1.9 s through both hops; the picture, the sign-in, the desktop | the page drops the password when the connection is up or has failed |
| the certificate's fingerprint | kept at the first connection (`known_desktops`, one line); with a digit of that line changed by hand the next connection stopped at stage `fingerprint`, the page told RDCleanPath error 16384, before any byte of the client went on | as designed (T2); the owner turns 16384 into its sentence (T4) |
| a resize, the page 1280x800 to 1600x900 | the desktop 1280x767 to 1600x867, the picture area under the bar, gathered for 300 ms | the picture follows the page's size |
| the bar's Windows key, then `notepad` and Enter typed | the Start menu, then Notepad | |
| `ABC !@# abc` typed in scancode mode, then in unicode mode | both lines read back right from the still | scancode by default; unicode by the bar's switch |
| Shift pressed once for each capital, in unicode mode | Windows offered Sticky Keys: in unicode mode the characters go as unicode but the modifiers as scancodes, so the guest saw five Shift presses in a row with nothing between | the rig holds Shift over a run of capitals, as a person does. A person who taps Shift five times in unicode mode meets the same question: for the tab's help to say (T4) |
| the bar's Ctrl+Alt+Del | the guest's secure screen; Escape back to the desktop | |
| Disconnect, then a second connection | the page told "ended: user initiated disconnect"; the second connection found the same session (Notepad open, the text in it) | |
| **the proxy after Disconnect** | the first run saw the WebSocket close at once; the next two runs saw it stay open 30 s after the page had said the session ended: the component doesn't always close its WebSocket | **the tab's owner closes its proxy when the page says `ended` or `failed`** (the rig does, and the proxy and the relay's `ssh` were over at once, none left); T4's tab does the same |
| the content policy of the plan (as a `<meta>`, so the browser enforces it) | two things refused at first: the backend fetches its WebAssembly from a `data:` URL inside its own module (refused by `connect-src`), and the component sets its sizes as `style` attributes on its own elements (six refusals of `style-src-attr`); its one `<style>` element was allowed by its hash | the policy adds `data:` to `connect-src` and `style-src-attr 'unsafe-inline'` (style attributes only; no script runs from either, nothing remote is loaded); the `<style>` is allowed by its SHA-256, which the build reads from the pinned package and a package of another shape stops the build. After the change nothing was refused |
| the console | only the component's own warning that it can't read the clipboard (no permission in a plain page; the page turns the component's clipboard off) | the clipboard's text is carried by messages in the tab (T4) |

**What a browser can't show**, left to the tab in VS Code (T4, the rest of proof 4): the webview's own policy and
its source (`vscode-webview://`), which chords VS Code keeps and which reach the page, a real keyboard's Shift in
scancode mode, the clipboard between VS Code and the desktop, and a hidden tab kept alive.

### In VS Code on Linux (plan 0.3 T4, 2026-12-27)

**The answer: yes on Linux; the real keyboard on Windows is T8's.** VS Code 1.151.1 from `.vscode-test`, on an
X server of its own (Xvfb, no window manager), with the built `.vsix` and the machine's own list; driven by
`xdotool` (real X key events), stills by ImageMagick's `import`, the clipboard by `xclip`, all three already on
the machine. "Hosts: Open desktop" on the Windows 11 guest, through the same two SSH hops as in the browser.

| What | Seen | What the code does because of it |
|---|---|---|
| the first connection from VS Code | the TLS upgrade failed in the proxy: `ERR_SSL_KEY_USAGE_BIT_INCORRECT`. VS Code's Node is Electron's, on BoringSSL, which refuses an ECDHE handshake signed by a certificate whose key usage has no digital signature; Windows' self-signed RDP certificate is such a one. Node's own OpenSSL (the browser rig's proxy) allows it | **the proxy tries once more on a new way in with TLS 1.2 and RSA key exchange only**, and says so in the log; the fingerprint check is the same. Connected in about 1 s after that |
| the picture | fitted to the tab under the bar, the guest's desktop | |
| `ABC !@#` typed, scancode mode, 120 ms a key | right, five runs of five | |
| the same in unicode mode, Shift held | right | |
| the same at 30 ms a key | keys lost now and then, in both modes; the browser rig (no VS Code) loses the same at that speed, and VS Code's own editor gets every key at 30 ms | not VS Code's: the component's or the guest's path. Held against `mstsc` in T5, and a person's typing in T8 |
| VS Code's chords with the tab focused, before the change | Ctrl+P reached the guest **and** opened Quick Open; Ctrl+N a new file, Ctrl+\` a terminal, Alt+F the File menu, Alt alone VS Code's menu bar, each also in the guest. A webview's host passes every key of the page on to the workbench, and contributed keybindings can't stop the menu bar | **the page's key gate**: a listener ahead of everything on the page takes the component's own key listeners while it mounts; a key goes to the component only and stops there, unless it is a chord VS Code keeps (`hostx.desktop.chordsForVsCode`, default `["f1"]`), which goes to VS Code only. A component whose listeners aren't of the known shape is left alone, with a warning in the page's console |
| after the change: Ctrl+P, Ctrl+Shift+P, Ctrl+Tab, Ctrl+W, Ctrl+N, Ctrl+\`, Ctrl+B, Ctrl+J, Ctrl+K, Ctrl+S, Ctrl+F, Ctrl+A, Ctrl+Z, Ctrl+Shift+E, Ctrl+, , Alt, Alt+F, Alt+V, Escape | each reached the guest only (the guest's console printed it, Notepad acted on it), VS Code did nothing | |
| Alt+F4 | reached the guest (its front window closed); VS Code stayed. Here no window manager could have taken it: on Windows the system may, which T8 sees | the bar's buttons stay for what the system keeps |
| F1, the chord that leaves | VS Code's command palette opened, nothing reached the guest; after Escape the keys went to the guest again with no click | |
| the focus after the palette | at first the keys went nowhere until the picture was clicked twice: the component acts on keys only while its canvas has the focus | the page gives the canvas the focus when the window gets it back, on a pointer down and when connected |
| VS Code's Select All | selected the page's bar text | the page's text can't be selected |
| text copied on the machine, pasted in the guest | pasted, once the tab was shown again (it was the active tab when the text was copied, so nothing had told the tab) | the text goes over when the tab becomes active, and also when VS Code's window gets the focus with the tab active: tried with a second VS Code window focused and then the first again, the text pasted |
| text copied in the guest | on the machine's clipboard at once | |
| another client took the session | the tab said the desktop ended, the proxy closed at once | the cause: "another connection took the desktop over", next "Connect again from the tab to take it back." |
| the tab hidden 10 min 24 s behind another editor, then shown | still connected: the guest's clock had moved on, the picture right, typing went in at once | a hidden tab keeps its page (`retainContextWhenHidden`) |
| the tab closed | the log said the tab closed and the proxy ended in the same 10 ms; read by the extension host's PID: no child left (the relay's two `ssh` had been its children), no socket, no listener (the listener had closed at its one connection, as designed) | |

**What waits for a real keyboard on Windows (T8):** Shift and the other modifiers from a person's keyboard in
scancode mode, typing at a person's speed, what Windows keeps (Alt+Tab, the Windows key, Ctrl+Alt+Del, Alt+F4 with
a window manager), and F1 leaving the tab there.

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

The plugin's lines on a tunnel (`Starting session...`, `Waiting for connections...`) go to stdout after hostx's own
line; a front reading the port takes the first line only.

### From a Windows laptop (0.2's T7)

Run 2026-12-27 on a laptop (Windows 11, OpenSSH for Windows 9.5p2, the bundle's Node; aws-cli 2.44.8,
session-manager-plugin 1.2.896, both by winget) against a new instance of the same kind (`i-0123456789abcdef0`,
no inbound rule), with a list in `%APPDATA%\hostx\hosts.d` outside any repository, removed after. The extension
from the commit before this one's fix, with the icon put in by hand (below).

| What | Seen |
|---|---|
| `hostx ssh <host> -- 'hostname; whoami'` | the `ProxyCommand` through Windows' OpenSSH and `cmd`: the host's name and `administrator`, in 4 s |
| `hostx cp` 1 MiB up, then back | 6 s each way; the same SHA-256; the local side a `C:\...` path, the host's `C:/...` |
| The first connection | ssh asks about the host's key (stored under `HostKeyAlias=hostx-<name>`); with no console to answer, it waits. A person answers in a terminal once |
| "Open terminal" in VS Code | a shell on the host; Ctrl+C reached the host's command; no console window of the plugin, neither a flash nor one left; closing the terminal left no `aws`, plugin or `ssh` process (read after) |
| "Open SSM shell" | the same: SSM's own PowerShell, Ctrl+C reached it, no console window, nothing left after |
| "Open files", a file made and saved | the folder listed; `t7-note.txt` saved and read back on the host with the same 17 bytes |
| The key | a key with a passphrase, served by the desktop's SSH agent (Bitwarden, a yes per connection); from a session with no agent ssh gets `Permission denied (publickey)` after the server accepts the key |
| A wrong clock | the laptop 5 hours fast: `aws` said `Signature not yet current`, through `hostx ssh` only a 403 `Server authentication failed`; right again after the time service ran (`docs/ssm.md` "What the laptop needs") |

**Found and fixed:** the `.vsix` left out `media/hosts.svg` (`.vscodeignore` let only `dist/` in), so the Hosts
icon was missing from the activity bar; the tests load the extension from its folder and couldn't see it.
`test/package-files.mjs` (run by `package`) now fails when a file the manifest names is not in the package.

Not measured: the seconds of the first listing of "Open files" (Lee: "all acted as described"). Not run from
Windows: `hostx tunnel` (proved from Linux above), a lapsed SSO sign-in.

## 0.1 on Windows (plan T8)

Run 2026-12-26 on a laptop (Windows 11, Windows PowerShell 5.1, OpenSSH for Windows 9.5p2, Node 26.15.1),
the bundle built from `a36e462` (SHA-256 `b575cca0…e4ca`; the release differs only in its version string, 0.1.0), against a Linux host over a VPN.

- **Set-up.** The laptop had no Node. winget's `OpenJS.NodeJS.LTS` has no user-scope installer (the MSI needs
  admin), so the official zip went to `%LOCALAPPDATA%\hostx\node` (checksum against `SHASUMS256.txt`), the bundle
  beside it with a `hostx.cmd` (`node.exe hostx.cjs %*`) and that folder on the user's PATH. 0.1's install is
  those three files; a packaged one is later work.
- **Seen, from a normal prompt:** `hostx check` and `hostx list` (the file's host plus a phone from
  `~/.ssh/config`); `hostx cred set test` (hidden prompt, asked twice), `cred list` (`keychain`, stored),
  `cred rm test`: Credential Manager, at the console; `hostx ssh <host>` (a shell on the host); `hostx sftp <host>`
  with `put` and `get` of a 7-byte file (same bytes back).
- **Over `ssh` into the laptop** (a key-based logon) the keychain has no vault (T6's 1312): `cred set` there says
  so; it works only at the console.
- **Bitwarden's SSH agent** holds the laptop's key and asks before every signature. Several connections started
  at once pile up prompts; those not answered make ssh print `agent refused operation` and `Permission denied
  (publickey)`. Not hostx's: plain `ssh` fails the same. Answer one prompt per connection.
- **Not run on Windows:** SSM (the plugin as a child of hostx, its console window, Ctrl+C, the `ProxyCommand`
  quoting): no AWS instance this task; 0.1 ships it proven from Linux only. `hostx tunnel`, `cp` from the laptop
  (`cp` was tried once over ssh while the agent was refusing; not repeated by Lee).

## 0.2 on Windows (plan T8)

Run 2026-12-27 on the laptop, Lee at the screen, the portable VS Code in `C:\tech\hostx-vscode`, the `.vsix` from CI's
artifact of `52037612830` (SHA-256 `d1c9a046…bb73`, the same on both ends), against `admin` by `direct` over the VPN.

| Step | Seen |
|---|---|
| The Hosts icon and tree | the icon in the activity bar; `lab` > `admin` (direct), `ssh` > two hosts from `~/.ssh/config` |
| "Open terminal" | a shell on `admin`, `hostname` answered `admin` |
| "Open files", a file made, edited, saved | `t8.txt` on the host with both lines. The editor wrote `CRLF` (VS Code's default on Windows), so the first line ends `^M`: the editor's setting, not hostx's |
| A file dragged in from Explorer | it landed on the host |
| A file out | dragging out of the folder is refused (VS Code allows it for local files only); right-click "Download..." works |
| 160 MB file in | it arrived whole (160 736 306 bytes) |
| A file over 512 MB | refused with the message "...is larger than 512 MB. Copy it with `hostx cp`...", nothing left on the host |
| Cancel on a copy | no partial file on the host, but a modal error box "Canceled" (issue 1) |
| "Hosts: edit the list" | opens `hosts.toml` (made on a yes, removed after); a line un-commented without its table: the tree's "The list has 1 error", the tab's red 1; mended: the hosts back. Does not reach `hosts.d` (issue 3) |
| "Hosts: connect to..." | a list of what to open; Terminal: the Bitwarden SSH agent prompted once, the shell loaded |
| VS Code closed and opened again | the folder and `t8.txt` back, with the second line; **three** agent prompts, not one: by Lee's feel one each for the hosts list, the terminal and the files (issue 2) |

Not measured: whether a console window flashed on "Open terminal" (Lee did not say); the seconds of the first listing.

## 0.2.1: the three issues of 0.2 (plan 0.3 T1)

Run 2026-12-27 on `admin` (Linux, VS Code 1.101.0 and stable, an `sshd` of the run's own; an `ssh` shim in front of
the system's counts every start).

| Issue | Seen |
|---|---|
| 1, a cancelled copy | the cause: the cancel went up as a `CancellationError`, which VS Code's main side can't tell from a failure once it has crossed the extension host, so its dialog showed "Canceled". Now a cancelled write that was creating a new file removes the partial file and ends as done, with a line in the log channel; a cancelled save of a file that was there still fails (the editor must stay unsaved). Tested as the decision (`a_cancelled_copy_ends_without_an_error`); the click on Cancel itself is not driven by the suite, and the Windows check is Lee's in T8 |
| 2, three agent prompts | **counted:** folder listing, stat, file read, file write and "Open files" at once, then again: one `ssh -s sftp` for the host (`reopen_starts_one_sftp_connection`; one start on 1.101.0, none new on stable, which reused a connection still held). The files share one connection per host already. The terminal is its own `ssh` (OpenSSH for Windows has no shared connections), so two prompts are the design (the files, the terminal); the third of Lee's count is not explained by any start counted here and is not reproduced on Linux. Nothing to fix in the extension; the README says "one prompt for the files, one per terminal" |
| 3, the list's files and the line | "Hosts: edit the list" with more than one file in the list is a pick of them (`hosts.toml` first, made on a yes when absent). A problem's line is the line of its table's header in its own file; a header written `[ host . "db 1" ]  # note`, or only as `[host.web-1.rdp]`, was missed and fell to line 1 (`a_problem_sits_on_its_own_line`) |

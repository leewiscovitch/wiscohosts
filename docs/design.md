---
summary: the design of hostx, the parts and how they work
status: current
---

# hostx: design

## Why

The owner looks after about a dozen Windows servers at work and a home lab. Reaching one today means remembering
which way in it has, which account it takes and which window does what. The owner wants one list where a host is picked
and its terminal, its files and its desktop open, already set up, and the same from a plain terminal.

## Goals

- One list of hosts, in groups, written once per site and kept outside the tool's repository.
- From the list: a terminal on the host, its files (browse, open, copy both ways), its desktop.
- The same list from a terminal with no VS Code (`hostx ssh <host>`), and from VS Code as a tree.
- Three ways in, per host: direct, through AWS SSM (the main one at work), through a relay command.
- Accounts of any kind (a domain's, a local administrator, anything else), named once, used by many hosts, typed
  once and kept in the operating system's own store.
- A host with no SSH server is made ready by one command, over SSM, that says first what it will change.
- Windows 11 first (a work laptop and a personal one), Linux too; macOS only as far as it costs nothing. Not in CI
  since 2026-12-26 (the owner: "I will never use/need it"; its runners queued for up to 15 minutes): the
  macOS keychain code stays as last proved on CI (`docs/proofs.md` "1"), untested after.

## Non-goals

- No server of ours on a host: no VS Code server, no agent. A host needs OpenSSH Server (for the terminal and the
  files) and Remote Desktop (for the desktop), both Windows' own.
- Not a replacement for Remote-SSH: no remote editing session with extensions on the host. A file is opened from
  the host and saved back.
- No inventory of record: the list says how to reach hosts, not what they are. Discovery from AWS is a later
  convenience that writes the same file.
- No WinRM in the first versions (below, "Making a host ready").
- No fleet actions (a command on twelve hosts at once). That is Ansible's and SSM's work.

## Anti-goals (a failure even if it works)

- A site's value in the repository, a test fixture, a commit message or a CI log.
- A password in a file, a log line, a command line another process can list, or VS Code's settings.
- A listener on anything but `127.0.0.1`, or the desktop's proxy taking a connection without its token. (A plain
  port forward, `hostx tunnel` or SSM's for the desktop and `mstsc`, is as open to the laptop's own processes as
  `ssh -L` is: a free port on `127.0.0.1`, closed with its use, and what it leads to still asks for its sign-in.
  Written here so it is a choice, not an oversight.)
- A change on a host that was not shown first, or that the tool can't say how to take back.
- A wrong field in the list guessed at and carried on with (no silent fix-ups).

## Constraints

- The work laptop may hold little: no administrator rights assumed, no Node installed, a proxy possible. The
  extension must run from the Marketplace file (or a `.vsix`) alone; AWS's CLI and its Session Manager plugin are
  needed only for hosts whose way in is SSM, and the owner's package list brings them.
- The system's OpenSSH (`ssh`, `sftp`, the agent) does every SSH connection. The tool composes its options and
  never holds a private key or speaks SSH's authentication itself.
- IronRDP's web client is taken from npm as published (MIT or Apache-2.0), pinned by version and hash, not built.
- TypeScript on Node 22 or newer, one library with two fronts (Approaches, C).

## Design

### The parts

```
packages/core        the library: the list, credentials, ways in, ssh options, the RDP proxy, the ready script
packages/cli         hostx, the command: one bundled file, run by node
packages/extension   the VS Code extension: the tree, the terminal, the files, the desktop tab
```

The extension carries the bundled CLI inside it and runs it with VS Code's own Node (`process.execPath` with
`ELECTRON_RUN_AS_NODE=1`) for what runs with no terminal (the list, the files' helpers), so a laptop with no Node
still works. The terminal it opens runs the system's `ssh` (or `aws` for SSM's shell) itself, with the command
line the core library composes: the same one `hostx ssh` would run. (Proof 2: on Windows VS Code's program has no
console to hand down, so `ssh` started below it as Node got a hidden console of its own; Lee's yes, 2026-12-26,
in lane vscode-hosts' session: "done/yes".) On a machine with Node, `hostx` is also on the PATH (npm, or the file copied).

### The list

`hosts.toml` and `hosts.d/*.toml` in the tool's config folder (`%APPDATA%\hostx` on Windows, `~/.config/hostx`
elsewhere), read in name order, a later file adding hosts and never changing an earlier one's (the same name twice
is an error that names both files). A site delivers a file into `hosts.d/` by its own means.

```toml
[defaults]                      # per file; a host's own key wins
via = "ssm"
aws_profile = "example"
aws_region = "eu-example-1"
credential = "domain-admin"

[credential.domain-admin]       # an account, named once; the password is never here
user = "svc-admin"
domain = "EXAMPLE"
store = "keychain"              # keychain | prompt | command | ec2

[credential.db-local]
user = "dbadmin"
store = "prompt"

[host.web-1]
group = "web"
instance = "i-0123456789abcdef0"   # with via = "ssm"
ssh_user = "Administrator"

[host.db-1]
group = "data"
via = "direct"
address = "db-1.example.test"
credential = ["db-local", "domain-admin"]   # several: the first is the default, the others are offered
rdp = { port = 3389, size = "fit" }

[host.build-1]
ssh_host = "build-1"            # everything SSH from ~/.ssh/config's entry of that name
via = "ssh-config"
```

- **`via`**: `direct` (an address), `ssm` (an instance id, a profile and a region), `relay` (a command whose stdin
  and stdout become the connection, with `{host}` and `{port}`), `ssh-config` (SSH's own file says it all: the tool
  adds nothing to `ssh <ssh_host>`; the desktop then goes through `ssh -W`).
- **Hosts from `~/.ssh/config`:** every `Host` with no wildcard, from the file and its `Include`s, is in the list
  as an SSH-only host in the group `ssh`, unless a `[host.*]` names it by `ssh_host`. So a
  `~/.ssh/config.d/*.conf` shows up with nothing written twice. `ssh -G <name>` is asked for a host's real values;
  the tool doesn't parse matches itself beyond the names.
- **Checks:** `hostx check` reads every file and says each error as `<file>: <host or key>: <what is wrong>`; an
  unknown key is an error, not skipped. Every other command stops on the same errors.
- The whole format is checked from 0.1 on, also the keys whose feature comes later (`rdp`, `ready_*`): a list
  written once stays valid, and a command not built yet says so.
- TOML because a person writes it and it has comments; parsed by a small pinned library.

### Credentials

A credential is a name, a user, an optional domain and a `store`. A host names one or a list (hosts are "a
mix"): the first is used unless another is picked (`hostx rdp <host> --as <name>`; in VS Code a pick list when
there is more than one).

| `store` | Where the password comes from |
|---|---|
| `keychain` (default) | the operating system's store, written by `hostx cred set <name>` (asked twice, no echo) |
| `prompt` | asked every time, kept nowhere |
| `command` | the output's first line of a command the site names (a password manager's CLI) |
| `ec2` | AWS's own Windows password for the instance, decrypted with the key pair's file the host names |

- The keychain: Windows' Credential Manager, macOS' Keychain, the Secret Service on Linux. The CLI and the
  extension must read the same entry, so VS Code's own secret store is not used. How Node reaches each without a
  compiled module is in "To prove first".
- On a machine with no such store (a headless Linux such as `admin`), `keychain` is an error that names `prompt`
  and `command`; the tool keeps no password file of its own there. The same holds on Windows in a key-based SSH
  logon, which has no credentials and so no vault (proved: `docs/proofs.md` "1").
- `hostx cred list` shows names, users and whether a password is stored; never a password. `hostx cred rm`.
- A password goes from the store to its use in memory: to the desktop tab by a message at connect time, to
  `mstsc` through Windows' own `cmdkey` entry for that host (removed when the session ends). Never as an argument.
- SSH uses keys and the agent, not these; `ssh_user` and SSH's own config say who.

### The ways in

One function in the library, `open(host, port)`, gives a connection to a port of the host:

| `via` | SSH (22) | Remote Desktop (3389) |
|---|---|---|
| `direct` | `ssh` to the address | a TCP connection |
| `ssm` | `ssh -o ProxyCommand="aws ssm start-session --document-name AWS-StartSSHSession ..."` | `aws ssm start-session --document-name AWS-StartPortForwardingSession` to a free local port, held open while the desktop is |
| `relay` | `ssh -o ProxyCommand=<the command>` | the command's stdin and stdout (as in the spike) |
| `ssh-config` | `ssh <ssh_host>` | `ssh -W localhost:3389 <ssh_host>`'s stdin and stdout |

- `hostx tunnel <host> <port>` does the same for any port and prints the local port, for whatever else is needed.
- AWS is reached only through the user's `aws` command and its plugin, with the profile and region of the host.
  The tool holds no AWS key. A session that needs a sign-in (SSO) fails with AWS's own words and the command to
  run (`aws sso login --profile ...`).
- **SSM with no SSH server yet:** `hostx shell <host>` opens SSM's own shell (PowerShell on Windows). The tree
  offers it as the terminal for a host that is not ready, beside "Make ready".

### The terminal and the files

- `hostx ssh <host> [command]` replaces itself with the system's `ssh` and the composed options. In VS Code, "Open
  terminal" makes a terminal whose process is that command, named after the host.
- `hostx sftp <host>` and `hostx cp <src> <dst>` (`web-1:C:/logs/x.log ./`) are the system's `sftp` and `scp` with
  the same options.
- **The files in VS Code:** a file system provider, `hostx://<host>/<path>`. "Open files" adds the host's folder
  to the Explorer (a folder the host's entry names, `files_root`, else the user's home). Behind it one
  `ssh -s sftp` process per host, kept while in use, and the SFTP protocol (version 3) spoken over its stdin and
  stdout by a client of the core's own (no library: proof 3). So the agent, `known_hosts`, the proxy command and every SSH setting are OpenSSH's, once. Upload and
  download are the Explorer's own drag, copy and paste. Large files show progress and can be cancelled.
  As built (0.2): a file is read and written whole in memory, a notice with Cancel from 8 MiB, a refusal above
  `hostx.files.maxMegabytes` (512) that names `hostx cp`; a connection unused for `hostx.files.idleMinutes` (10)
  is closed; a read that meets a dropped connection is tried once more, a save never (its sentence says the file
  on the host is incomplete and the text is still in the editor). A window with no folder open yet restarts its
  extensions when "Open files" adds the first one (VS Code's rule); the folder is there afterwards.
- A first connection to an unknown host shows SSH's own fingerprint question in the terminal. The files and the
  desktop never answer it themselves: they say "open a terminal on this host once".

### The desktop

- `hostx rdp <host>`: in VS Code, a tab with IronRDP's web component; from a terminal, the native client
  (`--native`: `mstsc` on Windows with a generated temporary `.rdp` file pointing at the tunnel's local port; on
  Linux whatever `rdp_native` names, else an error that says so).
- **The proxy** is the library's (the spike's, written properly): it listens on `127.0.0.1` at a free port, for
  one WebSocket connection, whose first message must carry the one-time token the tab was given; it reads the
  client's RDCleanPath request, opens the way in, passes the X.224 exchange, does the TLS upgrade, hands the
  certificate chain back and then moves bytes. It ends with the tab. It ignores the destination the client names
  and uses the host it was started for.
  As built (0.3 T2, the library's `rdp/`): the first TCP connection to the listener closes it; a request that is
  no WebSocket, a wrong token, or no first message in 10 s ends the proxy; each failure answers the client with an
  RDCleanPath error (103 the way in, 2 the X.224 exchange, 105 TLS, 16384 a changed certificate, 1 with HTTP 401 a
  wrong token) and says its stage (`token`, `request`, `way-in`, `x224`, `tls`, `fingerprint`). A preconnection
  blob or a VMConnect request is refused. The way in is `openPort` (shared with `hostx tunnel`): a relay's command
  and `aws` start in a process group of their own, which ends whole with the connection; such a child has no
  terminal, so a relay that asks for a password fails instead of asking.
  A host whose certificate allows no signature (Windows' self-signed one) fails an ECDHE handshake under
  BoringSSL (VS Code's Node): the proxy then tries once more, on a new way in, with TLS 1.2 and RSA key exchange
  only, and logs it (0.3 T4).
- **The server's certificate** is not checked against a CA (a Windows host's is self-signed as a rule). Its
  fingerprint is kept at the first connection, in a file beside the list, and a changed one stops the connection
  with both fingerprints shown and a command to accept the new one. NLA ties the sign-in to that key as well.
- **The tab:** a webview, kept when hidden. A bar above the picture: the host, Ctrl+Alt+Del, the Windows key, fit
  or real size, the key mode, disconnect. The picture follows the tab's size (the spike's resize). Clipboard text
  both ways when the tab has the focus. File transfer through the desktop is left for later (the files have SFTP).
  As built (0.3 T3, the page `packages/extension/src/desktop/page/`, its messages `desktop/protocol.ts`): the page
  runs in the webview and as a plain page (the live rig's browser); its content policy is the plan's with
  `data:` in `connect-src` (the RDP backend fetches its WebAssembly from a `data:` URL) and `style-src-attr
  'unsafe-inline'` (the component's sizes), its one `<style>` allowed by a hash the build reads; the component
  doesn't always close its WebSocket on Disconnect, so the tab's owner closes the proxy when the page says the
  session ended (`proofs.md` "4. The webview").
- **Keys:** the tab asks VS Code for the keyboard (a setting lists the chords VS Code keeps, default: only the
  one that leaves the tab). What the operating system keeps (Alt+Tab, the Windows key, Ctrl+Alt+Del) has buttons.
  Scancode mode by default; unicode mode by the bar's switch. Proved with a real keyboard before it is called
  done ("To prove first").
  As built (0.3 T4): VS Code's webview host passes every key of the page on to the workbench (keybindings, the
  menu bar's Alt), and a contributed keybinding can't stop the menu bar, so the page keeps the keys itself: a
  listener ahead of everything takes the component's own key listeners while it mounts and hands each key to the
  component only, except a chord VS Code keeps (`hostx.desktop.chordsForVsCode`, default `["f1"]`), which goes to
  VS Code only. The page gives the picture the focus back when the window gets it. The clipboard's text goes to
  the page when the tab becomes active or VS Code's window gets the focus with the tab active; the component's
  text-only clipboard is the page's own (`proofs.md` "4. The webview" "In VS Code on Linux").
- **Sign-in:** NLA with the host's credential. **NTLM is proven** (a local account). **Kerberos is not**: a
  domain account on a host or domain that refuses NTLM needs a KDC proxy, which the component supports and nobody
  here has run. Until it is proven the tab says "this host wants Kerberos; open it in the native client" and
  `--native` is the way. It is the first thing to prove against a test domain, because hosts are a mix.

### Making a host ready

`hostx ready <host>`: for a Windows host reached by SSM that has no SSH server.

- It runs one fixed PowerShell script through `aws ssm send-command` (`AWS-RunPowerShellScript`) and shows its
  output: the OpenSSH Server capability installed, the service started and set to automatic, the firewall rule
  for port 22 limited to what the host's entry says (`ready_firewall = "none"` when SSM is the only way in: SSH
  through SSM needs no inbound rule), the public key the list names (`ssh_public_key`, a file's path, in `[defaults]` or the host;
  none named is an error, never a guess from the agent) in `administrators_authorized_keys` with the owner and
  rights OpenSSH wants, PowerShell as the default shell if asked.
- `hostx ready <host> --check` runs the script's read-only half and says what would change. `--show` prints the
  script. The real run shows the check's answer first and asks `yes`; `--yes` for a site that automates it.
- `hostx ready <host> --undo` takes back what the tool's run added (its key's line, its firewall rule; the
  service stopped and disabled if the run installed it), from a small marker file the script leaves on the host.
- **WinRM:** not in the first versions. It only helps where SSM is absent, it works only from a Windows laptop
  (PowerShell remoting), and SSM is expected to be everywhere. Kept as a later `--over winrm` running the
  same script.
- Only an `ssh_user` that is an administrator on the host is in scope (that file serves no one else); another
  user's own `authorized_keys` is later.
- A Linux host is ready when `ssh` works; `ready` says so and does nothing.

### The VS Code extension

- A view "Hosts" in its own activity-bar container: groups, then hosts, each with an icon for what it has
  (terminal, files, desktop) and its way in as the description. The list is read again when a file changes.
- A host's actions (inline icons and the context menu): Open terminal, Open files, Open desktop, Open desktop in
  the native client, Make ready (shown when the check says not ready), Copy `hostx ssh` line. A quick pick
  ("Hosts: connect to...") does the same from the keyboard: host first, then the action.
- "Hosts: edit the list" opens the user's `hosts.toml`; "Hosts: check the list" shows `hostx check` as problems.
- The extension runs on the local side only (`extensionKind: ["ui"]`): in a Remote-SSH window it still uses the
  laptop's list, keys and AWS sign-in.
- No telemetry. A log channel with no secret in it.

### Messages

Two registers. The CLI's stderr: `hostx: <the operation>: <the cause>`. In VS Code, one
plain sentence and the next move: `The desktop on web-1 didn't open: AWS wants a new sign-in. Run "aws sso login
--profile example" in a terminal, then try again.`

### Tests

- Unit: the list's parser and every error line; the composed `ssh` options per way in; the RDCleanPath encoder
  and decoder against IronRDP's own test vectors (`crates/ironrdp-testsuite-core/tests/rdcleanpath.rs`); the
  proxy against a fake RDP server (X.224 answer, TLS) with a fake relay; the ready script's check half against
  recorded answers.
- A test that scans the repository for a site's words, from a patterns file kept outside it.
- By hand, written as a page: each way in, the files, the desktop with a real keyboard, on Windows 11 and Linux.

### Versions

| Version | What | Proof |
|---|---|---|
| 0.1 | the CLI: `check`, `list`, `ssh`, `shell`, `sftp`, `cp`, `tunnel`, `cred`; ways in `direct`, `relay`, `ssh-config`, `ssm` | hosts by `relay` and `direct`; SSM against a test instance |
| 0.2 | the extension: the tree, the terminal, the files | on a Windows laptop by the owner |
| 0.3 | the desktop: the tab, `--native`; Kerberos proven or the tab's refusal in place | a Windows test guest, a domain account |
| 0.4 | `ready` (`--check`, `--undo`) | a fresh Windows guest |
| later | discovery from AWS by tag into a `hosts.d` file, WinRM for `ready`, file transfer in the tab, sound | |

Each version is usable at work on its own; 0.1 and 0.2 need nothing on a host but its SSH server.

## To prove first

1. **The keychain from Node with no compiled module**, read by both fronts: Windows (Credential Manager through
   PowerShell, or a file protected by DPAPI for the user), macOS (`security`), Linux (`secret-tool`). If Windows'
   has no clean way, the fallback is the DPAPI file, said in the docs.
2. **The extension running its bundled CLI with VS Code's Node** on Windows, in a terminal and as a child.
3. **SFTP over `ssh -s sftp`'s pipes** against Windows' OpenSSH Server: paths with drive letters, big files, a
   dropped connection. (Done 2026-12-26, with a client of the core's own, not a library: `proofs.md` "3".)
4. **The webview:** WebAssembly under its content policy, a WebSocket to `127.0.0.1`, the keyboard (which chords
   arrive, Shift in scancode mode with a real keyboard), the clipboard, a hidden tab kept alive.
5. **Kerberos through a KDC proxy** with a domain account, against a test domain.
6. **SSM:** the SSH document and port forwarding on Windows instances, the plugin's behaviour as a child process
   on Windows (its console window, how it ends), a host name in the `ProxyCommand` under Windows' quoting.
7. **`mstsc` with a `cmdkey` entry against a local port**, and the entry's removal.
8. **The ready script** on Windows Server 2019, 2022 and 2025: the capability's install with no internet (WSUS),
   the marker, the undo.

**When a proof fails** (the builder's fallbacks, so the plan need not come back): 1, the DPAPI file. 2, a
single-file executable of the CLI inside the extension (Node's own way of making one). 3, a JavaScript SSH library
for the files only, with the agent, written down as the one exception to "the system's OpenSSH does every
connection". 5, the tab's refusal and the native client. 6 and 7 have no fallback: they are the feature. Each
proof is the first task of the version that needs it (1, 3, 6 before 0.1 and 0.2 are called done; 2, 4 in 0.2 and
0.3; 5, 7 in 0.3; 8 in 0.4), not a block before everything.

## Where it is built and tried

- **Built** in the tool's repository by its CI (lint, unit tests, the bundles, the `.vsix`), and on `admin`, which
  has Node 22 and no package manager: the plan's first task brings one by a role, not by hand.
- **The extension's own tests** run VS Code headless (`@vscode/test-electron` under a virtual display) in CI and
  on `admin`: the tree, the commands, the files provider against a local SSH server.
- **Windows:** a session drives what has no window over SSH (the CLI, the keychain, `aws`, `cmdkey`); what has
  one (the tab, a real keyboard, `mstsc`) is the owner at the laptop, each such step with its exact clicks and
  what to report.
- **Linux with a screen:** a Linux desktop, when the by-hand page gets there; not a blocker for 0.1.
- **At work:** only by the owner, on their own time, reported back in words that carry no value of the site ("the SSM
  desktop opened", not where). Nothing of the plan waits on it.

## Left to the builder

The TOML library; the SFTP client (ours, after proof 3); the bundler; the tree's icons; the settings' names; the exact
subcommand flags; the `.rdp` file's fields; how the files provider caches a folder's listing.


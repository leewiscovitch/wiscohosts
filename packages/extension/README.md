# Hosts (hostx) for VS Code

One list of hosts (`hostx`'s `hosts.d/*.toml` and `~/.ssh/config`), and from a host a terminal, over SSH, a relay
or SSM. Nothing is installed on the host but its SSH server, and nothing on this machine but VS Code: the
extension carries the `hostx` command and runs it with VS Code's own Node.

## What a laptop and a host need

- This machine: VS Code 1.101 or newer and the system's OpenSSH client (`ssh`; for the SSM shell also the AWS CLI).
- A host: an SSH server, with SFTP on for "Open files". Nothing is installed on it.

## The list

The extension reads `hosts.toml` (and `hosts.d/*.toml`) in the config folder, and the names in `~/.ssh/config`.
**Hosts: edit the list** opens `hosts.toml`; with none yet it offers to make one with a few commented examples.

```toml
[host.web-1]
address = "web-1.example.com"
user = "deploy"
```

`hostx help` in a terminal says every field. **Hosts: check the list** reads it again and puts each error as a
problem on its line, in the Problems panel; the problems follow the file when it is saved.

## The commands

The **Hosts** view in the activity bar shows the list by group. On a host:

- **Open terminal**: the system's `ssh` in a terminal of VS Code's.
- **Open SSM shell**: a host reached through SSM.
- **Open files**: the host's folder (`files_root`, or its home) added to the workspace as `hostx://<host>/...`:
  open, edit, save, copy in and out with the Explorer, over one `ssh -s sftp` per host.
- **Open desktop** (a host with an `rdp` table): the host's Windows desktop in a tab, through the same way in
  (IronRDP's web component; nothing listens but on `127.0.0.1`, for that one tab). A bar above the picture:
  Ctrl+Alt+Del, the Windows key, fit or real size, the key mode, disconnect. Every key goes to the desktop but
  the chords VS Code keeps (only F1 by default: the way out of the tab). Clipboard text both ways. The host's
  certificate is kept at the first connection; a changed one stops the tab with both fingerprints and a button
  to trust the new one. A domain account that needs Kerberos isn't signed in yet: the tab says so.
- **Close the files' connection**, **Copy hostx ssh line**.

Beside them (the Command Palette): **Hosts: connect to...**, **Hosts: edit the list**, **Hosts: check the list**,
**Hosts: read the list again**.

## Settings

- `hostx.files.idleMinutes` (10): a files' connection unused this long is closed.
- `hostx.files.maxMegabytes` (512): a larger file is refused; copy it with `hostx cp`.
- `hostx.desktop.keyMode` (`scancode`): the keys as the keyboard's positions, or `unicode` as the characters
  typed (for a keyboard layout the host doesn't have).
- `hostx.desktop.chordsForVsCode` (`["f1"]`): the chords VS Code keeps while a desktop tab has the focus, like
  `"ctrl+shift+p"`; everything else goes to the desktop.

## The files never ask

A host never met (its key not in `known_hosts`) or a key agent that wants an answer is a sentence that names the
terminal: open a terminal on the host once, then try again.

## More

The command-line `hostx` has its own page in the project's README. Install from a release's file:
`code --install-extension hostx-<version>.vsix`.

No key bindings, no telemetry. Licence: MIT.

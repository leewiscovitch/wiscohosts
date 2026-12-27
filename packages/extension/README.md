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
- **Close the files' connection**, **Copy hostx ssh line**.

Beside them (the Command Palette): **Hosts: connect to...**, **Hosts: edit the list**, **Hosts: check the list**,
**Hosts: read the list again**.

## Settings

- `hostx.files.idleMinutes` (10): a files' connection unused this long is closed.
- `hostx.files.maxMegabytes` (512): a larger file is refused; copy it with `hostx cp`.

## The files never ask

A host never met (its key not in `known_hosts`) or a key agent that wants an answer is a sentence that names the
terminal: open a terminal on the host once, then try again.

## More

The command-line `hostx` has its own page in the project's README. Install from a release's file:
`code --install-extension hostx-<version>.vsix`.

No key bindings, no telemetry. Licence: MIT.

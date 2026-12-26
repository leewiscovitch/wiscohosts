# Hosts (hostx) for VS Code

One list of hosts (`hostx`'s `hosts.d/*.toml` and `~/.ssh/config`), and from a host a terminal, over SSH, a relay
or SSM. Nothing is installed on the host but its SSH server, and nothing on this machine but VS Code: the
extension carries the `hostx` command and runs it with VS Code's own Node.

The **Hosts** view in the activity bar shows the list by group. On a host: **Open terminal** (the system's `ssh`
in a terminal of VS Code's), **Open SSM shell** (a host reached through SSM), **Open files** (the host's folder,
`files_root` or its home, added to the workspace as `hostx://<host>/...`: open, edit, save, copy in and out with the
Explorer, over one `ssh -s sftp` per host), **Close the files' connection**, **Copy hostx ssh line**.

The files never ask anything: a host never met (its key not in `known_hosts`) or a key agent that wants an answer
is a sentence that names the terminal; open one on the host once, then try again.

Settings: `hostx.files.idleMinutes` (10: a connection unused this long is closed), `hostx.files.maxMegabytes` (512:
a larger file is refused; copy it with `hostx cp`).

Install from a release's file: `code --install-extension hostx-<version>.vsix`.

No key bindings, no telemetry. Licence: MIT.

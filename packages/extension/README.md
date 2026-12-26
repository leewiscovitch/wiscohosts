# Hosts (hostx) for VS Code

One list of hosts (`hostx`'s `hosts.d/*.toml` and `~/.ssh/config`), and from a host a terminal, over SSH, a relay
or SSM. Nothing is installed on the host but its SSH server, and nothing on this machine but VS Code: the
extension carries the `hostx` command and runs it with VS Code's own Node.

This is the skeleton of 0.2: **Hosts: Open terminal** asks for a host's name and opens `hostx ssh <host>` in a
terminal. The tree and the files come next.

Install from a release's file: `code --install-extension hostx-<version>.vsix`.

No key bindings, no telemetry. Licence: MIT.

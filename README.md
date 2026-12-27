# hostx

One list of hosts, and the ways in to each (SSH, a relay, AWS SSM), for the terminal and for VS Code.

- A host list written once per site, kept outside this repository, in TOML.
- `hostx ssh`, `sftp`, `cp`, `tunnel`: the system's OpenSSH does every connection; the tool only composes it.
- Accounts named once, passwords kept in the operating system's own store, never in a file.
- A VS Code extension on the same library: the tree, the terminal, the files, later the desktop. The files share one SSH connection per host: with a key agent that asks for each use, one
  prompt for the files and one per terminal.

Work in progress: nothing is released yet. The design is in [docs/design.md](docs/design.md), the rules for
changing the code in [AGENTS.md](AGENTS.md). MIT licence.

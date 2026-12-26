# hostx: instructions for agents and people

This repository is public. `CLAUDE.md`, if present, imports this file.

## Rules

- **No value of any site in this repository:** no host name, address, account, domain, region or employer, in a
  file, a test fixture, a commit message or a CI log. Examples use `example`, `web-1`, `i-0123456789abcdef0`,
  `*.example.test`. `pnpm scan` passes before every commit, with the machine's private patterns file in place
  (`HOSTX_PRIVATE_PATTERNS`, default `~/.config/hostx/private-patterns`, kept outside the repository, never
  copied in). A line holding `scan:ok` is skipped: only for the scan's own fixtures.
- **A password is never** in a file, a log line, a command's arguments or an environment variable a child gets.
- **The system's OpenSSH does every SSH connection.** No SSH library, no private key read by the tool.
- **A wrong field stops the command** with `<file>: <host or key>: <what is wrong>`; an unknown key is an error.
  No silent fix-ups.
- **Error lines:** `hostx: <the operation, lowercase>: <the cause>`; `couldn't`, `can't`; no period at the end.
- **Listeners** on `127.0.0.1` only, a free port, closed with their use.
- Node 22.18 or newer; no dependency with a compiled part; every dependency pinned in the lockfile.

## Commands

`pnpm install --frozen-lockfile`, `pnpm lint` (types), `pnpm test`, `pnpm build`, `pnpm scan`; all exit 0 before a
commit. Node runs `.ts` only when it is built with TypeScript support (a distribution's Node may not be), so
`pnpm compile` (`tsc`, into `.build/`) comes first and the tests and the scan run the compiled files.
The compiled files resolve packages from the root's `node_modules`, so a package's runtime dependency is also a
root `devDependency` at the same exact version (`smol-toml`).

The extension: `pnpm --filter hostx build` (dist/), `pnpm --filter hostx package` (the `.vsix` in dist-vsix/),
`pnpm --filter hostx test:vscode` (its suite inside a real VS Code, downloaded into `.vscode-test/`: the
manifest's floor and stable; under `xvfb-run -a` on a Linux with no display). What needs no `vscode` import is
tested by `pnpm test` with the rest. Every child the CLI or the extension starts gets `childEnv(...)`: the
environment without `ELECTRON_RUN_AS_NODE`.

## Layout

```
packages/core   the library (the list, credentials, ways in, ssh options)
packages/cli    the `hostx` command
packages/extension  the VS Code extension (`hostx`): dist/extension.cjs, with the CLI's bundle beside it
tools/          scan.ts (the values scan) and its tests
docs/           design.md, the log (docs/log/, one file per entry)
```

## The log

One file per entry in `docs/log/`, named `<UTC date>-<HHMM>-<slug>.md`: done, checked, not run, next. The newest
three are read first in a new session.

# 2026-12-25 22:35 UTC · the hosts of ~/.ssh/config (plan task T3)

## Done

- `packages/core/src/sshconfig.ts`: `sshConfigHostNames(file, home?)`: every `Host` pattern with no `*`, `?` or
  `!`, in file order, each once; `Include` followed where it stands, `~` expanded, globs in name order, each file
  read once and at most 16 levels (a loop ends); `Match` adds nothing; a missing file is `[]`.
- A relative `Include` is taken from the **first** file's folder, as OpenSSH reads a user's relative Include from
  `~/.ssh`, not from the including file's folder (the plan said the file's folder; for `~/.ssh/config` itself the
  two are the same).
- `list.ts`: `mergeSshHosts(list, names)`: SSH-only hosts in group `ssh`, skipping a list's name or `ssh_host`
  and a name that isn't plain. `NAME` exported.

Checked: `pnpm test` (34 pass), `lint`, `build`, `scan` with the private patterns; a real config of 178 lines
read in 2 ms. Not run: CI (runs on push).

## Next

The ways in (plan task T4).

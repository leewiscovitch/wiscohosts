# 2026-12-26 04:50 UTC · 0.2 T1: proof 2 and the extension's skeleton (part done)

## Done

- `packages/extension`: the VS Code extension `leewiscovitch.hostx` (0.1.0 for now, equal to the CLI's): one
  `dist/extension.cjs` with the CLI's bundle `dist/hostx.cjs` beside it; `pnpm --filter hostx package` makes the
  `.vsix` (26 KB). Commands: "Hosts: Open terminal" (asks for a host) and a hidden `hostx.version`.
- `engines.vscode` `^1.101.0` (the first release on Node 22, from its release notes), `@types/vscode` 1.101.0.
- `childEnv` in the core: every child of the CLI (and of the extension) gets the environment without
  `ELECTRON_RUN_AS_NODE`.
- The suite inside VS Code (`@vscode/test-electron`, no mocha: a runner of its own) in 1.101.0 and stable, in CI
  on Ubuntu (xvfb) and Windows; it also runs on a Linux with Node 22. CI keeps the `.vsix` as an artifact.
- Proof 2 (docs/proofs.md "2"): VS Code's program runs the bundle as Node on Windows (first half: yes). As a
  terminal's process it doesn't work on Windows (no console to hand down): the terminal now runs the system's
  `ssh` itself (`bc962f2`), the design's paragraph changed with it.
- The scan skips `.vscode-test/` and reads the owner's name (the publisher id) as the repository's own.

Checked: `pnpm lint`, `test` (113, 112 pass, 1 skipped), `build`, `scan` on `admin`; the VS Code suite on `admin`
(1.101.0 and stable); CI green on `13054ba` and `bc962f2`. Not run: the terminal by hand with `bc962f2`'s `.vsix`
(the owner had gone; installed on the laptop, run in the morning).

## Next

The proof's second half again with `bc962f2`'s `.vsix` (VS Code quit and started first), then T2.

## Later, 05:00 UTC: the fixed build on a Windows test guest

The proof's second half with `bc962f2`'s `.vsix`, run by the agent on a Windows 11 test guest (a throwaway
OpenSSH on `127.0.0.1:2222` as the host, removed after): the terminal shows the remote shell, `ssh.exe` sits under
VS Code's terminal host with no console of its own, `hostname`, Ctrl+C, the resize (116 to 158 columns) and the bin
icon (nothing left) all as they should be (docs/proofs.md "2"). Left: the same by hand on the laptop.

## Later, 05:15 UTC: T1 done

The owner's run on the laptop: "worked fine"; nothing left running there. Proof 2 done. Next: T2 (proof 3, the
SFTP client).

A correction: the two "Later" lines above carry wrong times; the run on the test guest was at about 22:45 to
23:00 UTC and T1 was done at about 23:00 UTC the same day (the times were taken from the morning, not the clock).

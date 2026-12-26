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

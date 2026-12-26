// The extension as two files in dist/: extension.cjs (src/extension.ts and what it imports, `vscode` left to VS
// Code) and hostx.cjs (the CLI's own bundle, the same build the CLI's release carries), which the extension runs
// with VS Code's own program as Node. `--tests` also bundles test/suite into dist-test/suite.cjs for
// @vscode/test-electron.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "cli");

const common = { bundle: true, platform: "node", target: "node22", format: "cjs", external: ["vscode"], legalComments: "none", logLevel: "warning" };

execFileSync(process.execPath, [join(cli, "build.mjs")], { stdio: "inherit" });
mkdirSync(join(here, "dist"), { recursive: true });
mkdirSync(join(here, "dist-vsix"), { recursive: true }); // vsce package --out wants the folder to be there
copyFileSync(join(cli, "dist", "hostx.cjs"), join(here, "dist", "hostx.cjs"));

await build({ ...common, entryPoints: [join(here, "src", "extension.ts")], outfile: join(here, "dist", "extension.cjs") });

if (process.argv.includes("--tests")) {
  await build({ ...common, entryPoints: [join(here, "test", "suite", "index.ts")], outfile: join(here, "dist-test", "suite.cjs") });
}

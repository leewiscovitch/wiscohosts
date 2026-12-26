// The extension's own tests inside a real VS Code (downloaded by @vscode/test-electron into .vscode-test/): the
// extension from this folder, the suite from dist-test/ (node build.mjs --tests first). HOSTX_VSCODE_VERSION picks
// the release (default: the manifest's floor, then "stable" too when HOSTX_VSCODE_ALSO_STABLE is set).
import { runTests } from "@vscode/test-electron";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const floor = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).engines.vscode.replace(/^\^/, "");
const versions = process.env.HOSTX_VSCODE_VERSION ? [process.env.HOSTX_VSCODE_VERSION] : [floor, "stable"];

for (const version of versions) {
  console.log(`hostx: the suite in VS Code ${version}`);
  await runTests({
    version,
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, "dist-test", "suite.cjs"),
    extensionTestsEnv: { HOSTX_CONFIG_DIR: join(root, "test", "fixtures", "site"), HOME: join(root, "test", "fixtures", "site", "home") },
    launchArgs: ["--disable-extensions", "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes"],
  });
}

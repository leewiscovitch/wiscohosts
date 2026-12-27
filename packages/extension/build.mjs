// The extension as two files in dist/: extension.cjs (src/extension.ts and what it imports, `vscode` left to VS
// Code) and hostx.cjs (the CLI's own bundle, the same build the CLI's release carries), which the extension runs
// with VS Code's own program as Node; and dist/page/ (the desktop's page: page.js for the browser, with IronRDP's
// two packages inside, page.css, page.html). `--tests` also bundles test/suite into dist-test/suite.cjs for
// @vscode/test-electron; `--page` builds the page alone.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "cli");

const pageOnly = process.argv.includes("--page");

// The component adds one <style> of its own (a fixed text in its module); the page's content policy allows it by
// its SHA-256, read here from the pinned package. A newer package whose styles have another shape stops the build.
function componentStyleHashes() {
  const file = createRequire(import.meta.url).resolve("@devolutions/iron-remote-desktop");
  const text = readFileSync(file, "utf8");
  const found = [...text.matchAll(/hash: "svelte-[a-z0-9]+",\s*code: `([^`]*)`/g)].map((m) => m[1]);
  if (found.length !== 1 || /[\\$]/.test(found[0])) {
    throw new Error(`build: read the component's style: ${found.length} blocks of the known shape in ${file} (1 expected, with no escape)`);
  }
  return found.map((code) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`).join(" ");
}

async function buildPage() {
  const src = join(here, "src", "desktop", "page");
  const out = join(here, "dist", "page");
  mkdirSync(out, { recursive: true });
  await build({
    entryPoints: [join(src, "main.ts")],
    outfile: join(out, "page.js"),
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "chrome120",
    legalComments: "none",
    logLevel: "warning",
  });
  copyFileSync(join(src, "page.css"), join(out, "page.css"));
  const html = readFileSync(join(src, "page.html"), "utf8").replaceAll("{{style-hashes}}", componentStyleHashes());
  writeFileSync(join(out, "page.html"), html);
}

if (pageOnly) {
  await buildPage();
  process.exit(0);
}

const common = { bundle: true, platform: "node", target: "node22", format: "cjs", external: ["vscode"], legalComments: "none", logLevel: "warning" };

execFileSync(process.execPath, [join(cli, "build.mjs")], { stdio: "inherit" });
mkdirSync(join(here, "dist"), { recursive: true });
mkdirSync(join(here, "dist-vsix"), { recursive: true }); // vsce package --out wants the folder to be there
copyFileSync(join(cli, "dist", "hostx.cjs"), join(here, "dist", "hostx.cjs"));

await buildPage();
await build({ ...common, entryPoints: [join(here, "src", "extension.ts")], outfile: join(here, "dist", "extension.cjs") });

if (process.argv.includes("--tests")) {
  await build({ ...common, entryPoints: [join(here, "test", "suite", "index.ts")], outfile: join(here, "dist-test", "suite.cjs") });
}

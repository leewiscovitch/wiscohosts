// Every file the manifest names (main, the extension's icon, each view container's and view's icon) is in the
// package: `vsce ls` lists what `vsce package` would take after .vscodeignore. The tests inside VS Code load the
// extension from this folder, where every file exists, so they can't see a file the package leaves out.
// Run by `pnpm --filter hostx package` before the package is made, and by CI.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

export function namedFiles(m) {
  const named = [];
  if (m.main) named.push(m.main);
  if (typeof m.icon === "string") named.push(m.icon);
  // "$(name)" is one of VS Code's own icons (a codicon), not a file
  const icon = (i) => {
    if (typeof i === "string") { if (!i.startsWith("$(")) named.push(i); }
    else if (i && typeof i === "object") for (const v of Object.values(i)) if (typeof v === "string") named.push(v);
  };
  for (const list of Object.values(m.contributes?.viewsContainers ?? {})) for (const c of list) icon(c.icon);
  for (const list of Object.values(m.contributes?.views ?? {})) for (const v of list) icon(v.icon);
  for (const c of m.contributes?.commands ?? []) icon(c.icon);
  return [...new Set(named.map((p) => posix.normalize(p.replaceAll("\\", "/")).replace(/^\.\//, "")))];
}

const vsce = join(root, "node_modules", ".bin", process.platform === "win32" ? "vsce.cmd" : "vsce");
const listed = new Set(
  execFileSync(vsce, ["ls", "--no-dependencies"], { cwd: root, encoding: "utf8", shell: process.platform === "win32" })
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean),
);
const missing = namedFiles(manifest).filter((p) => !listed.has(p));
if (missing.length > 0) {
  console.error(`hostx package: files the manifest names are left out of the package: ${missing.join(", ")}`);
  process.exit(1);
}
console.log(`package files: ok (${namedFiles(manifest).length} named, ${listed.size} in the package)`);

// The values scan: no value of any site may be in this repository.
// Built-in patterns plus the lines of the private patterns file (kept outside the repository).
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type Hit = { file: string; line: number; match: string };

const allowed = new Set(["127.0.0.1", "0.0.0.0", "i-0123456789abcdef0"]);
const skipDirs = new Set(["node_modules", ".git", ".build", ".vscode-test"]); // .vscode-test: the VS Codes the extension's tests download
const marker = "scan:ok";
// The repository's own name and its owner's (the GitHub owner, the extension's publisher id): public by being here.
const ownName = /wiscohosts|leewiscovitch/gi;

export const builtInPatterns: RegExp[] = [
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /\bi-[0-9a-f]{8,17}\b/g,
  /\b\d{12}\b/g,
];

export function loadPrivatePatterns(path: string): RegExp[] {
  if (!existsSync(path)) {
    console.error("hostx-scan: no private patterns file");
    return [];
  }
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"))
    .map((l) => new RegExp(l, "gi"));
}

function* files(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!skipDirs.has(e.name)) yield* files(join(dir, e.name));
    } else if (e.isFile()) {
      yield join(dir, e.name);
    }
  }
}

export function scan(root: string, patterns: RegExp[]): Hit[] {
  const hits: Hit[] = [];
  for (const path of files(root)) {
    if (statSync(path).size > 2_000_000) continue;
    const text = readFileSync(path, "utf8");
    if (text.includes("\0")) continue;
    const file = relative(root, path).split(sep).join("/");
    text.split(/\r?\n/).forEach((raw, i) => {
      if (raw.includes(marker)) return;
      const line = raw.replace(ownName, "");
      for (const p of patterns) {
        for (const m of line.matchAll(new RegExp(p.source, p.flags.includes("g") ? p.flags : p.flags + "g"))) {
          if (!allowed.has(m[0])) hits.push({ file, line: i + 1, match: m[0] });
        }
      }
    });
  }
  return hits;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const privatePath = process.env.HOSTX_PRIVATE_PATTERNS ?? join(homedir(), ".config", "hostx", "private-patterns");
  const hits = scan(process.cwd(), [...builtInPatterns, ...loadPrivatePatterns(privatePath)]);
  for (const h of hits) console.log(`${h.file}:${h.line}: ${h.match}`);
  process.exit(hits.length > 0 ? 1 : 0);
}

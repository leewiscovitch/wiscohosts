import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";

// The names of SSH's own config: every `Host` pattern with no `*`, `?` or `!`, in file order, each once.
// `Include` is followed where it stands (inside a Host or Match block too: the names are read, not matched);
// `~` is the home folder, a relative path is from the first file's folder (OpenSSH reads a user's relative
// Include from ~/.ssh), globs are expanded in name order. Each file is read once, so a loop ends; at most 16
// levels deep, as OpenSSH. A file that can't be read adds nothing: SSH's own `ssh -G` reports its errors.

const MAX_DEPTH = 16;

export function sshConfigHostNames(file: string, home: string = homedir()): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  readConfig(resolve(file), dirname(resolve(file)), home, names, seen, 0);
  return [...new Set(names)];
}

// The config file and every file its `Include`s reached (read or not), for a watcher.
export function sshConfigFiles(file: string, home: string = homedir()): string[] {
  const seen = new Set<string>();
  readConfig(resolve(file), dirname(resolve(file)), home, [], seen, 0);
  return [...seen];
}

function readConfig(file: string, base: string, home: string, names: string[], seen: Set<string>, depth: number): void {
  if (seen.has(file) || depth > MAX_DEPTH) return;
  seen.add(file);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^([A-Za-z]+)\s*(?:=\s*|\s+)(.*)$/.exec(line);
    if (!m) continue;
    const keyword = m[1]!.toLowerCase();
    const args = words(m[2]!);
    if (keyword === "host") {
      for (const pattern of args) if (!/[*?!]/.test(pattern)) names.push(pattern);
    } else if (keyword === "include") {
      for (const path of args) {
        for (const included of expand(path, base, home)) readConfig(included, base, home, names, seen, depth + 1);
      }
    }
  }
}

// Splits arguments on blanks, keeping a double-quoted one whole; a word starting with `#` ends the line.
function words(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[2]?.startsWith("#")) break;
    out.push(m[1] ?? m[2]!);
  }
  return out;
}

function expand(path: string, base: string, home: string): string[] {
  let p = path;
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) p = join(home, p.slice(1));
  if (!isAbsolute(p)) p = join(base, p);
  const { root } = parse(p);
  const segments = p.slice(root.length).split(/[\\/]+/).filter((s) => s !== "");
  let found = [root];
  for (const segment of segments) {
    const next: string[] = [];
    for (const dir of found) {
      if (!/[*?]/.test(segment)) {
        next.push(join(dir, segment));
        continue;
      }
      const re = globToRegExp(segment);
      let entries: string[] = [];
      try {
        entries = readdirSync(dir).sort();
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.startsWith(".") && !segment.startsWith(".")) continue;
        if (re.test(e)) next.push(join(dir, e));
      }
    }
    found = next;
  }
  return found.filter((f) => {
    try {
      return statSync(f).isFile();
    } catch {
      return false;
    }
  });
}

function globToRegExp(glob: string): RegExp {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${body}$`);
}

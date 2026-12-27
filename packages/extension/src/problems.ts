// The list's errors as problems in a file (no vscode import): the line is the first whose text is the table's
// header (`[host.web-1]`, `[credential.ops]`) or a key `<where> =`; a place that matches no line is line 0.
// A place with a field (`host.web-1.address`) falls back to its table's header.

export interface ListProblem {
  file: string;
  line: number; // 0-based
  message: string;
}

const unquote = (s: string): string => s.replace(/"/g, "");

// A table header as its dotted path: comment, brackets and spaces around the dots removed, quotes dropped.
function headerPath(line: string): string | undefined {
  const m = /^\[\s*([^\][]*?)\s*\]/.exec(line.trim());
  if (m === null) return undefined;
  return unquote(m[1]!.replace(/\s*\.\s*/g, "."));
}

function lineOf(text: string | undefined, where: string): number {
  if (text === undefined) return 0;
  const lines = text.split(/\r?\n/);
  // the place, then each shorter one: host.web-1.address, then host.web-1; a table's own header, or the first
  // header of one below it (`[host.web-1.rdp]` when `[host.web-1]` is not written)
  const parts = where.split(".");
  for (let n = parts.length; n >= 2; n--) {
    const here = unquote(parts.slice(0, n).join("."));
    const i = lines.findIndex((l) => {
      const h = headerPath(l);
      if (h !== undefined) return h === here || h.startsWith(`${here}.`);
      const t = unquote(l.trim());
      return t.startsWith(`${here} =`) || t.startsWith(`${here}=`);
    });
    if (i >= 0) return i;
  }
  return 0;
}

export function problemsOf(
  errors: { file: string; where: string; what: string }[],
  read: (file: string) => string | undefined,
): ListProblem[] {
  const cache = new Map<string, string | undefined>();
  const text = (file: string): string | undefined => {
    if (!cache.has(file)) {
      try {
        cache.set(file, read(file));
      } catch {
        cache.set(file, undefined);
      }
    }
    return cache.get(file);
  };
  return errors.map((e) => ({ file: e.file, line: lineOf(text(e.file), e.where), message: `${e.where}: ${e.what}` }));
}

// Person-facing sentences (no vscode import): what didn't happen, then the cause in plain words.

export function sentence(what: string, hostName: string, cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const plain = raw
    .split("\n")[0]!
    .replace(/\b(?:E[A-Z]{3,}|errno\s*-?\d+)\b:?\s*/g, "")
    .replace(/\bat\s+\S+\s+\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/, "")
    .trim();
  return `The ${what} on ${hostName} didn't open: ${plain === "" ? "something went wrong" : plain}.`;
}

export function listErrors(count: number): string {
  return `The list has ${count} error${count === 1 ? "" : "s"}. Open "Hosts: check the list" to see them.`;
}

// A host's files: what didn't happen, the cause, the next move.
export function filesSentence(lead: string, c: { cause: string; next?: string }): string {
  return `${lead}: ${c.cause}.${c.next ? ` ${c.next}` : ""}`;
}

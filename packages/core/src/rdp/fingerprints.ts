import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NAME } from "../list.ts";

// The desktops' certificates, kept beside the list: `<configDir>/known_desktops`, one line a host,
// `<host name> sha256:<64 hex digits>` (SHA-256 of the server's certificate, DER). Blank lines and `#` comments
// are allowed; any other line stops the read with the file and the line. Written whole and renamed into place.

const FILE = "known_desktops";
const HEX = /^[0-9a-f]{64}$/;

interface Line {
  host?: string;
  sha256?: string;
  text: string;
}

function read(dir: string): Line[] {
  const file = join(dir, FILE);
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((text, i) => {
    const t = text.trim();
    if (t === "" || t.startsWith("#")) return { text };
    const m = /^(\S+)\s+sha256:(\S+)$/.exec(t);
    if (m === null || !NAME.test(m[1]!) || !HEX.test(m[2]!)) {
      throw new Error(`${file}: line ${i + 1}: not "<host> sha256:<64 hex digits>"`);
    }
    return { host: m[1]!, sha256: m[2]!, text };
  });
}

export function keptFingerprint(dir: string, host: string): string | undefined {
  return read(dir).find((l) => l.host === host)?.sha256;
}

// Replaces the host's line (a new one goes last).
export function keepFingerprint(dir: string, host: string, sha256: string): void {
  if (!NAME.test(host)) throw new Error(`keep the fingerprint: ${JSON.stringify(host)} is not a host name`);
  if (!HEX.test(sha256)) throw new Error("keep the fingerprint: not 64 lowercase hex digits");
  const lines = read(dir).filter((l) => l.host !== host);
  lines.push({ host, sha256, text: `${host} sha256:${sha256}` });
  mkdirSync(dir, { recursive: true });
  const file = join(dir, FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, lines.map((l) => l.text).join("\n") + "\n");
  renameSync(tmp, file);
}

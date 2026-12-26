import { realExec, type Exec } from "./exec.ts";
import { entryName, storeFailure, type SecretStore } from "./store.ts";

// macOS' Keychain through `security`, a generic password with service and label `hostx:<name>`, account `hostx`,
// in the default keychain. `security add-generic-password` would take the secret as an argument, so `set` runs
// `security -i` and writes the command on its stdin, the secret as hex (`-X`): no quoting, nothing in argv.

const NOT_FOUND = 44; // errSecItemNotFound, as security's exit code

function hex(s: string): string {
  return Buffer.from(s, "utf8").toString("hex");
}

export function passwordLine(stderr: string, name: string): string {
  const line = stderr.split("\n").find((l) => l.startsWith("password: "));
  if (line === undefined) throw storeFailure("read", name, "security: no password line in its answer");
  const value = line.slice("password: ".length);
  const hexed = /^0x([0-9A-Fa-f]*)(?:\s|$)/.exec(value);
  if (hexed) return Buffer.from(hexed[1]!, "hex").toString("utf8");
  if (value === "") return "";
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  throw storeFailure("read", name, "security: a password line it can't read");
}

export function macosStore(exec: Exec = realExec): SecretStore {
  return {
    kind: "Keychain",
    async available() {
      try {
        return (await exec(["security", "default-keychain"])).code === 0;
      } catch {
        return false;
      }
    },
    async get(name) {
      // -g says the password on stderr as `password: "<text>"` when every byte is printable ASCII, else as
      // `password: 0x<HEX>  "<escaped>"`; -w would print either form bare, and a hex-looking password would be
      // read wrong.
      const r = await exec(["security", "find-generic-password", "-a", "hostx", "-s", entryName(name), "-g"]);
      if (r.code === NOT_FOUND) return undefined;
      if (r.code !== 0) throw storeFailure("read", name, `security: ${r.stderr.trim() || `exit ${r.code}`}`);
      return passwordLine(r.stderr, name);
    },
    async set(name, secret) {
      const e = entryName(name);
      // -U replaces an entry already there; the names are plain (the list's check), so they need no quoting.
      const line = `add-generic-password -U -a hostx -s ${e} -l ${e} -X ${hex(secret)}\n`;
      const r = await exec(["security", "-i"], { input: line });
      // `security -i` exits 0 whatever a command did; a failed command prints its error on stderr.
      if (r.code !== 0 || r.stderr.trim() !== "") {
        throw storeFailure("store", name, `security: ${r.stderr.trim() || `exit ${r.code}`}`);
      }
    },
    async remove(name) {
      const r = await exec(["security", "delete-generic-password", "-a", "hostx", "-s", entryName(name)]);
      if (r.code === NOT_FOUND) return false;
      if (r.code !== 0) throw storeFailure("remove", name, `security: ${r.stderr.trim() || `exit ${r.code}`}`);
      return true;
    },
  };
}

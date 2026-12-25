import { realExec, type Exec } from "./exec.ts";
import { entryName, storeFailure, type SecretStore } from "./store.ts";

// The Secret Service (GNOME Keyring, KWallet's bridge, KeePassXC...) through `secret-tool` (libsecret's), an item
// with the attribute `service` = `hostx:<name>` and the same label. `secret-tool store` reads the secret from
// stdin. A headless machine (no session bus, no `secret-tool`) has no store: `available()` is false.

export function linuxStore(exec: Exec = realExec): SecretStore {
  return {
    kind: "Secret Service",
    async available() {
      try {
        // A lookup of a name never stored: exit 1 and nothing on stderr when the service answers.
        const r = await exec(["secret-tool", "lookup", "service", entryName("-probe")]);
        return (r.code === 0 || r.code === 1) && r.stderr.trim() === "";
      } catch {
        return false;
      }
    },
    async get(name) {
      const r = await exec(["secret-tool", "lookup", "service", entryName(name)]);
      if (r.code === 1 && r.stderr.trim() === "") return undefined;
      if (r.code !== 0) throw storeFailure("read", name, `secret-tool: ${r.stderr.trim() || `exit ${r.code}`}`);
      return r.stdout.replace(/\n$/, "");
    },
    async set(name, secret) {
      const e = entryName(name);
      const r = await exec(["secret-tool", "store", "--label", e, "service", e], { input: secret });
      if (r.code !== 0) throw storeFailure("store", name, `secret-tool: ${r.stderr.trim() || `exit ${r.code}`}`);
    },
    async remove(name) {
      // `secret-tool clear` exits 0 whether or not an item was there, so the item is looked up first.
      const e = entryName(name);
      const there = await exec(["secret-tool", "lookup", "service", e]);
      if (there.code === 1 && there.stderr.trim() === "") return false;
      const r = await exec(["secret-tool", "clear", "service", e]);
      if (r.code !== 0) throw storeFailure("remove", name, `secret-tool: ${r.stderr.trim() || `exit ${r.code}`}`);
      return true;
    },
  };
}

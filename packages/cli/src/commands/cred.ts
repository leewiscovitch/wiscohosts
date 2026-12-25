import { NAME } from "../../../core/src/list.ts";
import { NO_KEYCHAIN, storeFor, who, type Credential, type SecretStore } from "../../../core/src/index.ts";
import { EXIT, Failure, fromWays, readSite, usage, type Io, type Site } from "../context.ts";

// `hostx cred set|list|rm`: the passwords of the list's credentials in the system's store (store = "keychain").
// A password is asked with no echo and goes straight to the store; nothing here prints one.

function storeOf(io: Io): SecretStore {
  return io.store ?? storeFor(io.platform ?? process.platform);
}

function findCredential(site: Site, name: string, operation: string): Credential {
  const c = site.list.credentials.find((x) => x.name === name);
  if (c !== undefined) return c;
  const names = site.list.credentials.map((x) => x.name).sort();
  throw new Failure(operation, `no credential '${name}' (the credentials: ${names.join(", ") || "none"})`);
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    return fromWays(e);
  }
}

async function set(args: string[], io: Io): Promise<number> {
  if (args.length !== 1) throw usage("cred set takes one credential's name");
  const name = args[0]!;
  const operation = `store the password of '${name}'`;
  const site = readSite(io);
  const c = findCredential(site, name, operation);
  if (c.store !== "keychain") throw new Failure(operation, `its store is "${c.store}": nothing is kept for it`);
  const store = storeOf(io);
  if (!(await store.available())) throw new Failure(operation, NO_KEYCHAIN);
  if (io.ask === undefined) throw new Failure(operation, "no terminal to ask on");
  const first = await guarded(() => io.ask!(`Password of ${who(c)} (${name}): `));
  if (first === "") throw new Failure(operation, "it is empty; nothing stored");
  const again = await guarded(() => io.ask!("Again: "));
  if (again !== first) throw new Failure(operation, "the two didn't match; nothing stored");
  await guarded(() => store.set(name, first));
  io.out(`stored: ${name} in ${store.kind}`);
  return EXIT.done;
}

async function listCreds(args: string[], io: Io): Promise<number> {
  if (args.length !== 0) throw usage("cred list takes nothing more");
  const site = readSite(io);
  const creds = site.list.credentials;
  const store = storeOf(io);
  const keychain = creds.some((c) => c.store === "keychain") && (await store.available());
  const rows = [["NAME", "USER", "STORE", "STORED"]];
  for (const c of creds) {
    let stored = "-";
    if (c.store === "keychain" && keychain) stored = (await guarded(() => store.get(c.name))) === undefined ? "no" : "yes";
    rows.push([c.name, who(c), c.store, stored]);
  }
  if (creds.length === 0) {
    io.out("no credentials in the list");
    return EXIT.done;
  }
  const widths = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i]!.length)));
  for (const r of rows) io.out(r.map((col, i) => (i < 3 ? col.padEnd(widths[i]! + 2) : col)).join(""));
  if (creds.some((c) => c.store === "keychain") && !keychain) io.err(`hostx: read the keychain: ${NO_KEYCHAIN}`);
  return EXIT.done;
}

async function rm(args: string[], io: Io): Promise<number> {
  if (args.length !== 1) throw usage("cred rm takes one credential's name");
  const name = args[0]!;
  const operation = `remove the password of '${name}'`;
  // A name no longer in the list can still be removed: its entry outlives the credential.
  if (!NAME.test(name)) throw new Failure(operation, "not a credential's name");
  const store = storeOf(io);
  if (!(await store.available())) throw new Failure(operation, NO_KEYCHAIN);
  if (!(await guarded(() => store.remove(name)))) throw new Failure(operation, "none stored");
  io.out(`removed: ${name} from ${store.kind}`);
  return EXIT.done;
}

export async function cred(args: string[], io: Io): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "set") return set(rest, io);
  if (sub === "list") return listCreds(rest, io);
  if (sub === "rm") return rm(rest, io);
  throw usage(sub === undefined ? "cred needs set, list or rm" : `cred has no '${sub}'`);
}

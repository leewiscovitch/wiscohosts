import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse, TomlError } from "smol-toml";
import type { Credential, Host, List, ListError, Store, Via } from "./types.ts";

// The list: hosts.toml, then hosts.d/*.toml in name order. A later file adds hosts and credentials and never
// changes an earlier one's: the same name twice is an error naming both files. Every wrong field is an error
// (no silent fix-ups); a host or credential with an error is left out, and every command stops on errors.

export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const PLAIN = 'not a plain name: letters, digits, ".", "_" and "-", starting with a letter or digit, at most 63';
const PASSWORD = "a password is never written here: use `hostx cred set`";
// A DNS name, an IPv4 address or a bare IPv6 one; never starting with "-", so never an option, and no shell
// character, so it can be put into a relay's command.
export const ADDRESS = /^(?:[A-Za-z0-9][A-Za-z0-9.-]{0,252}|[0-9A-Fa-f]*:[0-9A-Fa-f:.]*)$/;
export const INSTANCE = /^m?i-[0-9a-f]{8,17}$/;
export const REGION = /^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/;
export const USER = /^[A-Za-z0-9_][A-Za-z0-9._@\\-]{0,63}$/;
const VIAS: Via[] = ["direct", "ssm", "relay", "ssh-config"];
const STORES: Store[] = ["keychain", "prompt", "command", "ec2"];
const REQUIRED: Record<Via, (keyof Host)[]> = {
  direct: ["address"],
  ssm: ["instance", "aws_profile", "aws_region"],
  relay: ["relay"],
  "ssh-config": ["ssh_host"],
};

type Table = Record<string, unknown>;
// A field's check: the value to keep, or the error's text.
type Field = (v: unknown, where: string, errors: string[][]) => { value: unknown } | string;

function isTable(v: unknown): v is Table {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);
}

function quoted(name: string): string {
  return NAME.test(name) ? name : JSON.stringify(name);
}

function text(re?: RegExp, bad?: string): Field {
  return (v) => {
    if (typeof v !== "string" || v === "") return "must be a string";
    if (re && !re.test(v)) return bad ?? "not allowed";
    return { value: v };
  };
}

function oneOf<T extends string>(values: readonly T[]): Field {
  const said = values.slice(0, -1).join(", ") + " or " + values[values.length - 1];
  return (v) => (typeof v === "string" && (values as readonly string[]).includes(v) ? { value: v } : `must be ${said}`);
}

const port: Field = (v) =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535
    ? { value: v }
    : "must be a port: a whole number from 1 to 65535";

const credentialNames: Field = (v) => {
  const names = typeof v === "string" ? [v] : v;
  if (!Array.isArray(names) || !names.every((n) => typeof n === "string" && n !== "")) {
    return "must be a credential's name or a list of names";
  }
  return { value: names as string[] };
};

const relayCommand: Field = (v) => {
  if (typeof v !== "string" || v === "") return "must be a string";
  if (!v.includes("{host}") || !v.includes("{port}")) return "must hold {host} and {port}";
  return { value: v };
};

const RDP_FIELDS: Record<string, Field> = { port, size: oneOf(["fit", "real"] as const) };

const rdp: Field = (v, where, errors) => {
  if (!isTable(v)) return "must be a table";
  const { values, bad } = checkFields(v, where, RDP_FIELDS, errors);
  if (bad.size > 0) return { value: undefined };
  return { value: { port: values.port ?? 3389, size: values.size ?? "fit" } };
};

const HOST_FIELDS: Record<string, Field> = {
  group: text(),
  via: oneOf(VIAS),
  address: text(ADDRESS, "not a host name or an address"),
  instance: text(INSTANCE, "not an instance id (i- and hex digits)"),
  aws_profile: text(NAME, PLAIN),
  aws_region: text(REGION, "not a region name"),
  relay: relayCommand,
  ssh_host: text(NAME, PLAIN),
  ssh_user: text(USER, "not a plain user name"),
  ssh_port: port,
  ssh_public_key: text(),
  credential: credentialNames,
  rdp,
  files_root: text(),
  ready_firewall: text(),
};

const CREDENTIAL_FIELDS: Record<string, Field> = {
  user: text(),
  domain: text(),
  store: oneOf(STORES),
  command: text(),
  key_file: text(),
};

// Checks a table's keys against its fields. Errors go to `errors` as [where, what]; `bad` names the keys that
// had one (a rdp table with a bad key is bad as a whole, its own errors already said).
function checkFields(
  table: Table,
  where: string,
  fields: Record<string, Field>,
  errors: string[][],
): { values: Table; bad: Set<string> } {
  const values: Table = {};
  const bad = new Set<string>();
  for (const [key, v] of Object.entries(table)) {
    const at = `${where}.${quoted(key)}`;
    const field = fields[key];
    if (!field) {
      errors.push([at, key === "password" ? PASSWORD : "unknown key"]);
      bad.add(key);
      continue;
    }
    const before = errors.length;
    const got = field(v, at, errors);
    if (typeof got === "string") {
      errors.push([at, got]);
      bad.add(key);
    } else if (errors.length > before) {
      bad.add(key);
    } else {
      values[key] = got.value;
    }
  }
  return { values, bad };
}

interface State {
  list: List;
  hostFrom: Map<string, string>; // every host name seen, valid or not, and its file
  credentialFrom: Map<string, string>;
  references: { file: string; where: string; host: Host }[];
}

function readFile(file: string, state: State): void {
  const errors: string[][] = [];
  const say = (where: string, what: string) => state.list.errors.push({ file, where, what });
  let doc: Table;
  try {
    doc = parse(readFileSync(file, "utf8"));
  } catch (e) {
    if (e instanceof TomlError) {
      const what = (e.message.split("\n")[0] ?? "").replace(/^Invalid TOML document: /, "");
      say(`line ${e.line}`, what);
    } else {
      say("file", `couldn't read it: ${(e as NodeJS.ErrnoException).code ?? String(e)}`);
    }
    return;
  }
  state.list.files.push(file);

  for (const key of Object.keys(doc)) {
    if (!["defaults", "credential", "host"].includes(key)) {
      say(quoted(key), key === "password" ? PASSWORD : "unknown key");
    }
  }

  let defaults: { values: Table; bad: Set<string> } = { values: {}, bad: new Set() };
  if (doc.defaults !== undefined) {
    if (isTable(doc.defaults)) defaults = checkFields(doc.defaults, "defaults", HOST_FIELDS, errors);
    else errors.push(["defaults", "must be a table"]);
  }
  flush(errors, say);

  for (const [name, entry] of Object.entries(section(doc, "credential", say))) {
    const where = `credential.${quoted(name)}`;
    const credential = readCredential(name, entry, where, errors);
    const earlier = state.credentialFrom.get(name);
    if (earlier !== undefined) errors.push([where, `also in ${earlier}`]);
    else if (NAME.test(name)) state.credentialFrom.set(name, file);
    if (errors.length === 0 && credential) state.list.credentials.push({ ...credential, source: file });
    flush(errors, say);
  }

  for (const [name, entry] of Object.entries(section(doc, "host", say))) {
    const where = `host.${quoted(name)}`;
    const host = readHost(name, entry, where, defaults, errors);
    const earlier = state.hostFrom.get(name);
    if (earlier !== undefined) errors.push([where, `also in ${earlier}`]);
    else if (NAME.test(name)) state.hostFrom.set(name, file);
    if (errors.length === 0 && host) {
      const full: Host = { ...host, source: file };
      state.list.hosts.push(full);
      state.references.push({ file, where: `${where}.credential`, host: full });
    }
    flush(errors, say);
  }
}

function flush(errors: string[][], say: (where: string, what: string) => void): void {
  for (const [where, what] of errors) say(where!, what!);
  errors.length = 0;
}

function section(doc: Table, key: string, say: (where: string, what: string) => void): Table {
  const v = doc[key];
  if (v === undefined) return {};
  if (!isTable(v)) {
    say(key, "must be a table");
    return {};
  }
  return v;
}

function readCredential(name: string, entry: unknown, where: string, errors: string[][]): Omit<Credential, "source"> | undefined {
  if (!NAME.test(name)) {
    errors.push([where, PLAIN]);
    return undefined;
  }
  if (!isTable(entry)) {
    errors.push([where, "must be a table"]);
    return undefined;
  }
  const { values, bad } = checkFields(entry, where, CREDENTIAL_FIELDS, errors);
  const store = (values.store as Store | undefined) ?? "keychain";
  if (values.user === undefined && !bad.has("user")) errors.push([where, "user is required"]);
  if (!bad.has("store")) {
    if (store === "command" && values.command === undefined && !bad.has("command")) {
      errors.push([where, 'command is required with store = "command"']);
    }
    if (store === "ec2" && values.key_file === undefined && !bad.has("key_file")) {
      errors.push([where, 'key_file is required with store = "ec2"']);
    }
    if (store !== "command" && values.command !== undefined) {
      errors.push([`${where}.command`, 'only with store = "command"']);
    }
    if (store !== "ec2" && values.key_file !== undefined) {
      errors.push([`${where}.key_file`, 'only with store = "ec2"']);
    }
  }
  const credential: Omit<Credential, "source"> = { name, user: values.user as string, store };
  for (const key of ["domain", "command", "key_file"] as const) {
    if (values[key] !== undefined) credential[key] = values[key] as string;
  }
  return credential;
}

function readHost(
  name: string,
  entry: unknown,
  where: string,
  defaults: { values: Table; bad: Set<string> },
  errors: string[][],
): Omit<Host, "source"> | undefined {
  if (!NAME.test(name)) {
    errors.push([where, PLAIN]);
    return undefined;
  }
  if (!isTable(entry)) {
    errors.push([where, "must be a table"]);
    return undefined;
  }
  const own = checkFields(entry, where, HOST_FIELDS, errors);
  const values: Table = { ...defaults.values, ...own.values };
  // A key whose value was wrong (here, or in the defaults and not set here) is said once, not again as missing.
  const bad = new Set([...own.bad, ...[...defaults.bad].filter((k) => !(k in entry))]);
  const via = values.via as Via | undefined;
  if (via === undefined) {
    if (!bad.has("via")) errors.push([where, "via is required: direct, ssm, relay or ssh-config"]);
    return undefined;
  }
  for (const key of REQUIRED[via]) {
    if (values[key] === undefined && !bad.has(key)) errors.push([where, `${key} is required with via = "${via}"`]);
  }
  const host: Omit<Host, "source"> = {
    name,
    group: (values.group as string | undefined) ?? "hosts",
    via,
    credentials: (values.credential as string[] | undefined) ?? [],
  };
  for (const [key, v] of Object.entries(values)) {
    if (["group", "via", "credential"].includes(key) || v === undefined) continue;
    (host as unknown as Table)[key] = v;
  }
  return host;
}

function hostsDFiles(dir: string, say: (file: string, what: string) => void): string[] {
  const d = join(dir, "hosts.d");
  try {
    return readdirSync(d)
      .filter((n) => n.endsWith(".toml") && !n.startsWith("."))
      .sort()
      .map((n) => join(d, n));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") say(d, `couldn't read it: ${code ?? String(e)}`);
    return [];
  }
}

export function loadList(dir: string): List {
  const state: State = {
    list: { hosts: [], credentials: [], errors: [], files: [] },
    hostFrom: new Map(),
    credentialFrom: new Map(),
    references: [],
  };
  try {
    const files: string[] = [];
    const main = join(dir, "hosts.toml");
    let mainExists = false;
    try {
      mainExists = statSync(main).isFile();
    } catch {
      mainExists = false;
    }
    if (mainExists) files.push(main);
    files.push(...hostsDFiles(dir, (file, what) => state.list.errors.push({ file, where: "folder", what })));
    for (const file of files) readFile(file, state);

    // A credential is named by any file's hosts; known only once every file is read.
    const dropped = new Set<Host>();
    for (const { file, where, host } of state.references) {
      for (const name of host.credentials) {
        if (!state.credentialFrom.has(name)) {
          state.list.errors.push({ file, where, what: `no credential is named ${JSON.stringify(name)}` });
          dropped.add(host);
        }
      }
    }
    state.list.hosts = state.list.hosts.filter((h) => !dropped.has(h));
  } catch (e) {
    state.list.errors.push({ file: dir, where: "folder", what: `couldn't read it: ${String(e)}` });
  }
  return state.list;
}

// Adds SSH's own hosts (sshConfigHostNames) as SSH-only hosts in the group `ssh`, unless the list has the name
// as a host's name or its `ssh_host`. A name the list's rule refuses is left out: SSH's file isn't ours to judge.
export function mergeSshHosts(list: List, names: string[]): List {
  const taken = new Set<string>();
  for (const h of list.hosts) {
    taken.add(h.name);
    if (h.ssh_host !== undefined) taken.add(h.ssh_host);
  }
  const added: Host[] = [];
  for (const name of names) {
    if (taken.has(name) || !NAME.test(name)) continue;
    taken.add(name);
    added.push({ name, group: "ssh", via: "ssh-config", ssh_host: name, credentials: [], source: "~/.ssh/config" });
  }
  return { ...list, hosts: [...list.hosts, ...added] };
}

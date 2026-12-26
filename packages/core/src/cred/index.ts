import { homedir } from "node:os";
import { ec2PasswordCommand } from "../aws.ts";
import type { Credential, Host } from "../types.ts";
import { realExec, type Exec } from "./exec.ts";
import { linuxStore } from "./linux.ts";
import { macosStore } from "./macos.ts";
import { splitCommand } from "./prompt.ts";
import { storeFailure, type SecretStore } from "./store.ts";
import { windowsStore } from "./windows.ts";

// A credential's password, from where its `store` says. It stays in memory: no file, no log line, no argument.

export type { Exec, ExecOptions, ExecResult } from "./exec.ts";
export { realExec } from "./exec.ts";
export { askHidden, splitCommand, type Terminal } from "./prompt.ts";
export { entryName, type SecretStore } from "./store.ts";

export function storeFor(platform: NodeJS.Platform, exec: Exec = realExec): SecretStore {
  if (platform === "win32") return windowsStore(exec);
  if (platform === "darwin") return macosStore(exec);
  return linuxStore(exec);
}

export const NO_KEYCHAIN = 'no keychain on this machine (store = "prompt" asks each time, store = "command" runs a password manager)';

export interface SecretDeps {
  store?: SecretStore; // else storeFor(platform)
  exec?: Exec;
  platform?: NodeJS.Platform;
  host?: Host; // the host the password is for: store = "ec2" reads AWS's password of its instance
  home?: string; // for a key_file under ~/ (else the user's home)
}

export function who(cred: Credential): string {
  return cred.domain === undefined ? cred.user : `${cred.domain}\\${cred.user}`;
}

export async function secretFor(cred: Credential, ask: (q: string) => Promise<string>, deps: SecretDeps = {}): Promise<string> {
  const exec = deps.exec ?? realExec;
  const read = `cred: read the password of '${cred.name}'`;
  switch (cred.store) {
    case "keychain": {
      const store = deps.store ?? storeFor(deps.platform ?? process.platform, exec);
      if (!(await store.available())) throw storeFailure("read", cred.name, NO_KEYCHAIN);
      const secret = await store.get(cred.name);
      if (secret === undefined) throw storeFailure("read", cred.name, `none stored (hostx cred set ${cred.name})`);
      return secret;
    }
    case "prompt":
      return ask(`Password of ${who(cred)} (${cred.name}): `);
    case "command": {
      let argv: string[];
      try {
        argv = splitCommand(cred.command ?? "");
      } catch (e) {
        throw new Error(`${read}: its command can't be read: ${(e as Error).message}`);
      }
      let r;
      try {
        // stdin and stderr stay the terminal's: a password manager may ask to be unlocked, and says its own errors.
        r = await exec(argv, { stderr: "inherit" });
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        throw new Error(`${read}: ${code === "ENOENT" ? `${argv[0]} is not on the PATH` : `its command didn't start (${code ?? "error"})`}`);
      }
      // The output is never put in a message: it may be the secret.
      if (r.code !== 0) throw new Error(`${read}: its command exited ${r.code}`);
      const first = r.stdout.split(/\r?\n/)[0] ?? "";
      if (first === "") throw new Error(`${read}: its command printed nothing`);
      return first;
    }
    case "ec2": {
      if (deps.host === undefined) throw new Error(`${read}: store = "ec2" needs the host it is for`);
      let argv: string[];
      try {
        argv = ec2PasswordCommand(deps.host, cred.key_file ?? "", deps.home ?? homedir());
      } catch (e) {
        throw new Error(`${read}: ${(e as Error).message.replace(/^ways: [^:]+: /, "")}`);
      }
      let r;
      try {
        // stderr stays the terminal's: a lapsed sign-in or a denied call is said by aws in its own words.
        r = await exec(argv, { input: "", stderr: "inherit" });
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        throw new Error(`${read}: ${code === "ENOENT" ? "aws is not on the PATH" : `aws didn't start (${code ?? "error"})`}`);
      }
      if (r.code !== 0) throw new Error(`${read}: aws exited ${r.code} (its own message is above)`);
      let data: unknown;
      try {
        data = (JSON.parse(r.stdout) as { PasswordData?: unknown }).PasswordData;
      } catch {
        data = undefined;
      }
      if (typeof data !== "string") throw new Error(`${read}: aws's answer is not the JSON expected`);
      if (data === "") {
        throw new Error(`${read}: AWS has no password for ${argv[4]} yet (it comes a few minutes after the first start, and only for an instance launched with a key pair)`);
      }
      return data;
    }
  }
}

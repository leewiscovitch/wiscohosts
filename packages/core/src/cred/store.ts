// The operating system's secret store, one interface on each system. A store keeps a secret under the entry
// `hostx:<credential>`, the same for the CLI and the extension.

export interface SecretStore {
  kind: string; // the store's own name, for messages: "Credential Manager", "Keychain", "Secret Service"
  get(name: string): Promise<string | undefined>; // undefined: none stored
  set(name: string, secret: string): Promise<void>; // replaces a stored one
  remove(name: string): Promise<boolean>; // false: none was stored
  available(): Promise<boolean>; // the store answers on this machine, in this logon
}

export function entryName(credential: string): string {
  return `hostx:${credential}`;
}

// The PowerShell script's own exit codes (windows.ts).
export const CODE = { notFound: 3, noLogonSession: 4 } as const;

const VERB = { read: "read", store: "store", remove: "remove" } as const;

// `cred: <operation>: <cause>`, turned into the command's line by the CLI.
export function storeFailure(operation: keyof typeof VERB, name: string, cause: string): Error {
  return new Error(`cred: ${VERB[operation]} the password of '${name}': ${cause}`);
}

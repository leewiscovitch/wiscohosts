// The list's shapes: what loadList gives every command.

export type Via = "direct" | "ssm" | "relay" | "ssh-config";
export type Store = "keychain" | "prompt" | "command" | "ec2";

export interface Credential {
  name: string;
  user: string;
  domain?: string;
  store: Store;
  command?: string;
  key_file?: string;
  source: string; // the file it came from
}

export interface Host {
  name: string;
  group: string;
  via: Via;
  source: string; // the file it came from
  address?: string;
  instance?: string;
  aws_profile?: string;
  aws_region?: string;
  relay?: string;
  ssh_host?: string;
  ssh_user?: string;
  ssh_port?: number;
  ssh_public_key?: string;
  credentials: string[]; // names; [] when none; the first is the default
  rdp?: { port: number; size: "fit" | "real" };
  files_root?: string;
  ready_firewall?: "none" | "any" | string;
}

// Printed as `${file}: ${where}: ${what}`.
export interface ListError {
  file: string;
  where: string;
  what: string;
}

export interface List {
  hosts: Host[];
  credentials: Credential[];
  errors: ListError[];
  files: string[];
}

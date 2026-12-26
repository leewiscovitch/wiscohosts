import { homedir } from "node:os";
import { join } from "node:path";
import { loadList, mergeSshHosts } from "./list.ts";
import { configDir } from "./paths.ts";
import { sshConfigFiles, sshConfigHostNames } from "./sshconfig.ts";
import type { Host, List } from "./types.ts";

// The site: the list and SSH's own names read once, for the CLI and the extension alike.
export interface Site {
  dir: string; // the config folder
  list: List; // the list's hosts and SSH's own, merged; `errors` holds the list's errors
  listHosts: number; // how many came from the list's files
  sshHosts: number; // how many came from ~/.ssh/config
  watch: string[]; // what a change of means "read again": the config folder, hosts.d, ~/.ssh/config and its includes
}

export function loadSite(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Site {
  const dir = configDir(env, platform);
  const home = env.HOME || env.USERPROFILE || homedir();
  const sshConfig = join(home, ".ssh", "config");
  const read = loadList(dir);
  const watch = [dir, join(dir, "hosts.d"), ...sshConfigFiles(sshConfig, home)];
  // A list with errors adds none of its own hosts: a half-read list would show hosts that are not wanted.
  const own: List = read.errors.length > 0 ? { ...read, hosts: [] } : read;
  const list = mergeSshHosts(own, sshConfigHostNames(sshConfig, home));
  return { dir, list, listHosts: own.hosts.length, sshHosts: list.hosts.length - own.hosts.length, watch };
}

export interface HostHas {
  terminal: boolean;
  shell: boolean;
  files: boolean;
  desktop: boolean;
}

export function hostHas(host: Host): HostHas {
  return { terminal: true, shell: host.via === "ssm", files: true, desktop: host.rdp !== undefined };
}

import type { Host } from "../../../core/src/index.ts";

// A host's file as a URI: hostx://<host>/<the server's own path>, each path segment percent-encoded, so a name
// holding a space, '#', '%' or '?' survives VS Code's parsing. Windows' servers name paths /C:/Users/...; the
// path is kept exactly, a trailing slash too.

export class HostGone extends Error {
  readonly hostName: string;
  constructor(hostName: string) {
    super(`files: find the host: ${hostName} isn't in the list`);
    this.name = "HostGone";
    this.hostName = hostName;
  }
}

export function toUri(hostName: string, path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `hostx://${hostName}${p.split("/").map(encodeURIComponent).join("/")}`;
}

// uri as VS Code hands it over: the authority, the path with its escapes undone. The authority is matched
// exactly, else without regard to case when exactly one host fits; anything else is no host at all.
export function fromUri(uri: { authority: string; path: string }, hosts: Host[]): { host: Host; path: string } {
  const exact = hosts.find((h) => h.name === uri.authority);
  let host = exact;
  if (host === undefined) {
    const lower = uri.authority.toLowerCase();
    const fits = hosts.filter((h) => h.name.toLowerCase() === lower);
    if (fits.length === 1) host = fits[0];
  }
  if (host === undefined) throw new HostGone(uri.authority);
  return { host, path: uri.path === "" ? "/" : uri.path };
}

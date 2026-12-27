import { basename } from "node:path/posix";
import * as vscode from "vscode";
import { childEnv, sftpPipe, spawnTransport, SftpClient, SftpError, type Host, type SftpAttrs, type Transfer } from "../../../core/src/index.ts";
import { log } from "../log.ts";
import { filesSentence } from "../messages.ts";
import { endsQuietly } from "./cancel.ts";
import { causeOf } from "./causes.ts";
import type { Sessions } from "./sessions.ts";
import { fromUri, HostGone } from "./uri.ts";

// The files of a host as hostx://<host>/<path>: a file system provider over the host's SFTP connection
// (sessions.ts). A file is read and written whole in memory (VS Code's stable interface has no other way); from
// PROGRESS_BYTES a notice with Cancel shows how far it is; above the cap (hostx.files.maxMegabytes) it is
// refused, with the CLI's copy named.

const PROGRESS_BYTES = 8 * 1024 * 1024;
const MB = 1024 * 1024;

// ssh's stderr of each host's latest connection, for the cause when it ends.
const stderrs = new Map<string, string>();

// One `ssh -s sftp` for the host. When it doesn't start, ssh's stderr is waited for (a little) before the error
// goes up, so the cause can be read from it.
export async function openClient(host: Host): Promise<SftpClient> {
  const t = spawnTransport(sftpPipe(host), childEnv(process.env));
  stderrs.set(host.name, "");
  void t.ended.then((e) => stderrs.set(host.name, e.stderr));
  try {
    return await SftpClient.open(t, { timeoutMs: 30_000 });
  } catch (e) {
    const late = new Promise<void>((r) => setTimeout(r, 1000).unref());
    await Promise.race([t.ended.then(() => {}), late]);
    throw e;
  }
}

export function stderrOf(hostName: string): string {
  return stderrs.get(hostName) ?? "";
}

export interface ProviderDeps {
  sessions: Sessions;
  hosts: () => Host[];
  maxMegabytes: () => number;
}

function kindOf(a: SftpAttrs): vscode.FileType {
  return a.isDirectory ? vscode.FileType.Directory : a.isSymlink ? vscode.FileType.SymbolicLink : vscode.FileType.File;
}

export class HostFiles implements vscode.FileSystemProvider {
  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
  }

  // The Explorer reads again by itself; a host's own changes are not followed.
  watch(): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }

  stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    return this.on(uri, "read", "Reading", async (c, path) => {
      const a = await c.lstat(path);
      let type = kindOf(a);
      let size = a.size ?? 0;
      if (a.isSymlink) {
        const target = await c.stat(path).catch(() => undefined); // a link to nothing stays a link
        if (target !== undefined) {
          type = vscode.FileType.SymbolicLink | kindOf(target);
          size = target.size ?? 0;
        }
      }
      const mtime = (a.mtime ?? 0) * 1000;
      return { type, ctime: mtime, mtime, size };
    });
  }

  readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    return this.on(uri, "read", "Listing", async (c, path) => {
      const entries = await c.readdir(path);
      const base = path.endsWith("/") ? path : `${path}/`;
      return Promise.all(
        entries.map(async ({ name, attrs }): Promise<[string, vscode.FileType]> => {
          if (!attrs.isSymlink) return [name, kindOf(attrs)];
          const target = await c.stat(base + name).catch(() => undefined);
          return [name, vscode.FileType.SymbolicLink | (target === undefined ? 0 : kindOf(target))];
        }),
      );
    });
  }

  readFile(uri: vscode.Uri): Promise<Uint8Array> {
    return this.on(uri, "read", "Reading", async (c, path, host) => {
      const size = (await c.stat(path)).size ?? 0;
      this.capped(size, host, path);
      return this.withProgress(size, `Reading ${basename(path)} from ${host.name}`, (t) => c.readFile(path, t));
    });
  }

  writeFile(uri: vscode.Uri, content: Uint8Array, options: { create: boolean; overwrite: boolean }): Promise<void> {
    return this.on(uri, "write", "Saving", async (c, path, host) => {
      this.capped(content.length, host, path);
      let existed = true;
      if (options.create) existed = await c.lstat(path).then(() => true, () => false);
      try {
        await this.withProgress(content.length, `Saving ${basename(path)} to ${host.name}`, (t) =>
          c.writeFile(path, content, { create: options.create, overwrite: options.overwrite, ...t }),
        );
      } catch (e) {
        if (!(e instanceof SftpError && e.kind === "cancelled" && endsQuietly(options, existed))) throw e;
        await c.remove(path).catch(() => {}); // the cancelled write left what it had written
        log(`files: copy to ${host.name}:${path}: cancelled, the partial file removed`);
        return;
      }
      this.changed.fire([{ type: existed ? vscode.FileChangeType.Changed : vscode.FileChangeType.Created, uri }]);
    });
  }

  createDirectory(uri: vscode.Uri): Promise<void> {
    return this.on(uri, "write", "Making the folder", async (c, path) => {
      await c.mkdir(path);
      this.changed.fire([{ type: vscode.FileChangeType.Created, uri }]);
    });
  }

  delete(uri: vscode.Uri, options: { recursive: boolean }): Promise<void> {
    return this.on(uri, "write", "Deleting", async (c, path) => {
      const a = await c.lstat(path);
      if (!a.isDirectory) await c.remove(path);
      else if (options.recursive) await removeTree(c, path);
      else await c.rmdir(path);
      this.changed.fire([{ type: vscode.FileChangeType.Deleted, uri }]);
    });
  }

  rename(oldUri: vscode.Uri, newUri: vscode.Uri, options: { overwrite: boolean }): Promise<void> {
    return this.on(oldUri, "write", "Renaming", async (c, from, host) => {
      const to = this.resolve(newUri);
      if (to.host.name !== host.name) {
        throw vscode.FileSystemError.NoPermissions(`A move from ${host.name} to ${to.host.name} isn't done here: copy the files, then delete them.`);
      }
      await c.rename(from, to.path, options);
      this.changed.fire([
        { type: vscode.FileChangeType.Deleted, uri: oldUri },
        { type: vscode.FileChangeType.Created, uri: newUri },
      ]);
    });
  }

  private resolve(uri: vscode.Uri): { host: Host; path: string } {
    try {
      return fromUri(uri, this.deps.hosts());
    } catch (e) {
      if (e instanceof HostGone) {
        const c = causeOf(e, "", e.hostName);
        throw vscode.FileSystemError.Unavailable(filesSentence(`The files on ${e.hostName} can't be reached`, c));
      }
      throw e;
    }
  }

  private capped(size: number, host: Host, path: string): void {
    const cap = this.deps.maxMegabytes();
    if (size > cap * MB) {
      throw vscode.FileSystemError.NoPermissions(`${basename(path)} is larger than ${cap} MB. Copy it with "hostx cp ${host.name}:${path} ." in a terminal.`);
    }
  }

  private async withProgress<T>(size: number, title: string, fn: (t: Transfer) => Promise<T>): Promise<T> {
    if (size < PROGRESS_BYTES) return fn({});
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      async (progress, token) => {
        const ac = new AbortController();
        token.onCancellationRequested(() => ac.abort());
        let shown = 0;
        return fn({
          signal: ac.signal,
          onProgress: (done) => {
            const pct = Math.floor((done / size) * 100);
            if (pct > shown) {
              progress.report({ increment: pct - shown, message: `${Math.floor(done / MB)} of ${Math.ceil(size / MB)} MB` });
              shown = pct;
            }
          },
        });
      },
    );
  }

  // fn on the uri's host and path; every failure becomes VS Code's kind of error with a sentence.
  private async on<T>(
    uri: vscode.Uri,
    kind: "read" | "write",
    doing: string,
    fn: (c: SftpClient, path: string, host: Host) => Promise<T>,
  ): Promise<T> {
    const { host, path } = this.resolve(uri);
    try {
      return await this.deps.sessions.run(host, kind, (c) => fn(c, path, host));
    } catch (e) {
      if (e instanceof vscode.FileSystemError) throw e;
      throw toFsError(e, uri, host, path, kind, doing);
    }
  }
}

// The folder's content, deepest first, then the folder. A link to a folder is removed as a link, not followed.
async function removeTree(c: SftpClient, path: string): Promise<void> {
  const base = path.endsWith("/") ? path : `${path}/`;
  for (const { name, attrs } of await c.readdir(path)) {
    if (attrs.isDirectory && !attrs.isSymlink) await removeTree(c, base + name);
    else await c.remove(base + name);
  }
  await c.rmdir(path);
}

export function toFsError(e: unknown, uri: vscode.Uri, host: Host, path: string, kind: "read" | "write", doing: string): Error {
  log(`files: ${doing.toLowerCase()} ${host.name}:${path}: ${e instanceof Error ? e.message : String(e)}`);
  if (e instanceof SftpError) {
    switch (e.kind) {
      case "no-such-file":
        return vscode.FileSystemError.FileNotFound(uri);
      case "permission-denied":
        return vscode.FileSystemError.NoPermissions(uri);
      case "exists":
        return vscode.FileSystemError.FileExists(uri);
      case "cancelled":
        return new vscode.CancellationError();
      default:
        break;
    }
    if (kind === "write" && doing === "Saving" && (e.kind === "connection-lost" || e.kind === "timeout")) {
      return vscode.FileSystemError.Unavailable(
        `The save of ${basename(path)} to ${host.name} broke off part-way: the file on the host is incomplete. Your text is still in the editor; save again.`,
      );
    }
  }
  const c = causeOf(e, stderrOf(host.name), host.name);
  const what = path === "/" || doing === "Listing" ? path : basename(path);
  return vscode.FileSystemError.Unavailable(filesSentence(`${doing} ${what} on ${host.name} didn't work`, c));
}

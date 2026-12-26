import { SftpError, type Host, type SftpClient } from "../../../core/src/index.ts";

// One SFTP connection per host, opened on the first call and shared: calls made while it opens wait for that one
// opening (one ssh process, one agent prompt). A connection that ended is forgotten, and the next call opens a
// new one. A read that met the end of its connection is tried once more on a new one; a write never is (it may
// have changed the file part-way). A connection unused for idleMs is closed.

interface Entry {
  opening: Promise<SftpClient>;
  client?: SftpClient;
  busy: number;
  last: number;
  timer?: NodeJS.Timeout;
}

export interface SessionDeps {
  open: (host: Host) => Promise<SftpClient>;
  idleMs: number;
  now?: () => number;
}

export class Sessions {
  private readonly open: (host: Host) => Promise<SftpClient>;
  private readonly now: () => number;
  private readonly entries = new Map<string, Entry>();
  idleMs: number;

  constructor(deps: SessionDeps) {
    this.open = deps.open;
    this.idleMs = deps.idleMs;
    this.now = deps.now ?? Date.now;
  }

  get(host: Host): Promise<SftpClient> {
    const had = this.entries.get(host.name);
    if (had !== undefined) {
      had.last = this.now();
      this.arm(host.name, had);
      return had.opening;
    }
    const entry: Entry = { opening: this.open(host), busy: 0, last: this.now() };
    this.entries.set(host.name, entry);
    entry.opening.then(
      (client) => {
        entry.client = client;
        void client.closed.then(() => this.forget(host.name, entry));
        this.arm(host.name, entry);
      },
      () => this.forget(host.name, entry),
    );
    return entry.opening;
  }

  // fn on the host's connection; kind says whether a lost connection may be met by trying again.
  async run<T>(host: Host, kind: "read" | "write", fn: (c: SftpClient) => Promise<T>): Promise<T> {
    try {
      return await this.once(host, fn);
    } catch (e) {
      if (kind === "write" || !(e instanceof SftpError) || e.kind !== "connection-lost") throw e;
      return this.once(host, fn);
    }
  }

  close(hostName: string): void {
    const entry = this.entries.get(hostName);
    if (entry === undefined) return;
    this.forget(hostName, entry);
    if (entry.client !== undefined) entry.client.close();
    else entry.opening.then((c) => c.close(), () => {});
  }

  closeAll(): void {
    for (const name of [...this.entries.keys()]) this.close(name);
  }

  private async once<T>(host: Host, fn: (c: SftpClient) => Promise<T>): Promise<T> {
    const client = await this.get(host);
    const entry = this.entries.get(host.name);
    if (entry !== undefined) entry.busy++;
    try {
      return await fn(client);
    } catch (e) {
      // The connection that failed is not the one the next call gets.
      if (e instanceof SftpError && e.kind === "connection-lost" && entry?.client === client) this.forget(host.name, entry);
      throw e;
    } finally {
      if (entry !== undefined) {
        entry.busy--;
        entry.last = this.now();
        this.arm(host.name, entry);
      }
    }
  }

  private forget(hostName: string, entry: Entry): void {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    if (this.entries.get(hostName) === entry) this.entries.delete(hostName);
  }

  // The idle check runs idleMs after the last use; a connection in use is looked at again later.
  private arm(hostName: string, entry: Entry): void {
    if (entry.client === undefined || this.entries.get(hostName) !== entry) return;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    const wait = Math.max(0, entry.last + this.idleMs - this.now());
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (this.entries.get(hostName) !== entry) return;
      if (entry.busy > 0 || this.now() - entry.last < this.idleMs) {
        if (entry.busy === 0) this.arm(hostName, entry);
        return;
      }
      this.close(hostName);
    }, wait);
    entry.timer.unref?.();
  }
}

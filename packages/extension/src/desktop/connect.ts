import { createHash } from "node:crypto";
import {
  keepFingerprint,
  keptFingerprint,
  portPlan,
  type Credential,
  type Host,
  type OpenPort,
  type PortConn,
  type PortDeps,
  type ProxyEnd,
  type ProxyOptions,
  type RdpProxy,
} from "../../../core/src/index.ts";
import { desktopCause, type DesktopCause } from "./causes.ts";
import type { FromPage, KeyMode, ToPage } from "./protocol.ts";

// One desktop's life, with everything it started (no vscode import: the tab is tab.ts). connect() starts a proxy
// whose way in is the host's (openPort), then sends the page one `connect` with the proxy's address, its token and
// the account. The page's end (ended or failed) closes the proxy: the component doesn't always close its
// WebSocket. A password the host refused is never sent again by itself: its hash is kept (in memory only), and a
// store that gives the same one again makes the person be asked instead. The password is in no event, log line or
// field of this object once it has been posted; a typed one that worked is held for takeTyped() alone.

export interface DesktopDeps {
  startProxy: (o: ProxyOptions) => Promise<RdpProxy>;
  openPort: (conn: PortConn, d: PortDeps) => Promise<OpenPort>;
  secret: (cred: Credential) => Promise<string>; // from its store (prompt: asked; an Error named "Cancelled": no answer)
  ask: (question: string) => Promise<string | undefined>; // a password typed now; undefined: cancelled
  post: (m: ToPage) => void;
  on: (e: DesktopEvent) => void;
  log: (line: string) => void; // the operator's lines; never a password
  dir: string; // where known_desktops is (the list's folder)
  keyMode: () => KeyMode;
  settleMs?: number; // how long the page's end waits for the proxy's own end; 500
}

export type DesktopEvent =
  | { type: "connecting" }
  | { type: "connected"; typed: boolean } // typed: the password was typed now (the tab may offer to store it)
  | { type: "failed" | "ended"; cause: DesktopCause; seen?: string; kept?: string }
  | { type: "cancelled" }
  | { type: "clipboard"; text: string };

// The desktop's starting size; the page fits it to its own size as soon as it is up.
const START = { width: 1280, height: 800 };

const hash = (s: string): string => createHash("sha256").update(s).digest("hex");

export class Desktop {
  readonly host: Host;
  readonly cred: Credential;
  private readonly deps: DesktopDeps;
  private ready = false;
  private wanted = false;
  private closed = false;
  private starting = false;
  private proxy: RdpProxy | undefined;
  private stderr = "";
  private sent: { hash: string; typed: string | undefined } | undefined; // the password in flight
  private typed: string | undefined; // a typed password that worked, until takeTyped()
  private readonly refused = new Set<string>();

  constructor(host: Host, cred: Credential, deps: DesktopDeps) {
    this.host = host;
    this.cred = cred;
    this.deps = deps;
  }

  // Connects, or waits for the page's ready and then connects. `typed`: a password the person just typed.
  async connect(typed?: string): Promise<void> {
    if (this.closed || this.starting) return;
    if (!this.ready) {
      this.wanted = true;
      return;
    }
    this.wanted = false;
    this.starting = true;
    try {
      await this.start(typed);
    } finally {
      this.starting = false;
    }
  }

  private async start(typedNow: string | undefined): Promise<void> {
    this.endProxy();
    if (this.host.rdp === undefined) {
      this.deps.on({ type: "failed", cause: { cause: `${this.host.name} has no desktop in the list`, next: 'Add an "rdp" table to it with "Hosts: edit the list".' } });
      return;
    }
    let password = typedNow;
    let typed = typedNow !== undefined;
    if (password === undefined) {
      try {
        password = await this.deps.secret(this.cred);
      } catch (e) {
        if (e instanceof Error && e.name === "Cancelled") {
          this.deps.on({ type: "cancelled" });
          return;
        }
        const m = e instanceof Error ? e.message : String(e);
        this.deps.log(`desktop: ${this.host.name}: ${m}`);
        this.deps.on({ type: "failed", cause: { cause: `the password couldn't be read: ${m.replace(/^cred: [^:]+: /, "")}` } });
        return;
      }
    }
    if (this.refused.has(hash(password))) {
      password = await this.deps.ask(`The password of ${this.who()} for ${this.host.name} was refused. Type it again:`);
      typed = true;
      if (password === undefined || this.closed) {
        this.deps.on({ type: "cancelled" });
        return;
      }
    }
    let plan: PortConn;
    try {
      plan = portPlan(this.host, this.host.rdp.port);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      this.deps.log(`desktop: ${this.host.name}: ${m}`);
      this.deps.on({ type: "failed", cause: { cause: m.replace(/^ways: [^:]+: /, ""), kind: "way-in" } });
      return;
    }
    this.stderr = "";
    const dir = this.deps.dir;
    const name = this.host.name;
    const proxy = await this.deps.startProxy({
      open: () => this.deps.openPort(plan, { stderr: (t) => this.keepStderr(t) }),
      kept: keptFingerprint(dir, name),
      note: (line) => this.deps.log(`desktop: ${name}: ${line}`),
      keep: (sha) => {
        keepFingerprint(dir, name, sha);
        this.deps.log(`desktop: ${name}: kept the certificate's fingerprint sha256:${sha} (known_desktops)`);
      },
    });
    if (this.closed) {
      proxy.close();
      return;
    }
    this.proxy = proxy;
    void proxy.ended.then((e) => this.deps.log(`desktop: ${name}: the proxy ended: ${this.endLine(e)}`));
    this.sent = { hash: hash(password), typed: typed ? password : undefined };
    this.deps.log(`desktop: ${name}: connecting as ${this.who()} through 127.0.0.1:${proxy.port}`);
    this.deps.on({ type: "connecting" });
    this.deps.post({
      type: "connect",
      proxy: `ws://127.0.0.1:${proxy.port}`,
      token: proxy.token,
      user: this.cred.user,
      domain: this.cred.domain ?? "",
      password,
      width: START.width,
      height: START.height,
      keyMode: this.deps.keyMode(),
    });
  }

  onPage(m: FromPage): void {
    switch (m.type) {
      case "ready":
        this.ready = true;
        if (this.wanted) void this.connect();
        return;
      case "state":
        if (m.state === "connected") {
          const typed = this.sent?.typed;
          this.sent = undefined;
          this.typed = typed;
          this.deps.log(`desktop: ${this.host.name}: connected`);
          this.deps.on({ type: "connected", typed: typed !== undefined });
        } else if (m.state === "ended" || m.state === "failed") {
          void this.pageEnded(m.state, m.detail ?? "");
        }
        return;
      case "clipboard":
        this.deps.on({ type: "clipboard", text: m.text });
        return;
      case "ask-reconnect":
        void this.connect();
        return;
    }
  }

  // The page's end: the proxy's own end, if it comes within settleMs, says more (its stage, the fingerprints).
  private async pageEnded(state: "ended" | "failed", detail: string): Promise<void> {
    const proxy = this.proxy;
    const sent = this.sent;
    this.sent = undefined;
    let end: ProxyEnd | undefined;
    if (proxy !== undefined) {
      end = await Promise.race([proxy.ended, new Promise<undefined>((r) => setTimeout(r, this.deps.settleMs ?? 500))]);
      if (this.proxy === proxy) this.endProxy();
    }
    this.deps.log(`desktop: ${this.host.name}: the page said ${state}: ${detail.split("\n")[0]!.slice(0, 300)}`);
    const failedProxy = end !== undefined && end.kind === "failed" ? end : undefined;
    const cause = failedProxy !== undefined ? desktopCause(failedProxy, this.host.name, this.stderr) : desktopCause({ detail }, this.host.name);
    if (cause.kind === "password" && sent !== undefined) this.refused.add(sent.hash);
    this.deps.on({
      type: state,
      cause,
      ...(failedProxy?.seen !== undefined ? { seen: failedProxy.seen } : {}),
      ...(failedProxy?.kept !== undefined ? { kept: failedProxy.kept } : {}),
    });
  }

  // The person trusts the certificate the host showed: kept, and connected again.
  async trust(sha256: string): Promise<void> {
    if (this.closed) return;
    keepFingerprint(this.deps.dir, this.host.name, sha256);
    this.deps.log(`desktop: ${this.host.name}: the new certificate trusted, sha256:${sha256} kept`);
    await this.connect();
  }

  // The typed password that worked, once (for the tab to store); after that, none is held.
  takeTyped(): string | undefined {
    const t = this.typed;
    this.typed = undefined;
    return t;
  }

  sendClipboard(text: string): void {
    if (this.ready && !this.closed) this.deps.post({ type: "clipboard", text });
  }

  setKeyMode(mode: KeyMode): void {
    if (this.ready && !this.closed) this.deps.post({ type: "key-mode", mode });
  }

  disconnect(): void {
    if (this.ready && !this.closed) this.deps.post({ type: "disconnect" });
  }

  // The proxy, its way in's children, the listener; safe to call twice.
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.sent = undefined;
    this.typed = undefined;
    this.endProxy();
  }

  private endProxy(): void {
    const p = this.proxy;
    this.proxy = undefined;
    p?.close();
  }

  private keepStderr(t: string): void {
    this.stderr = (this.stderr + t).slice(-4096);
  }

  private who(): string {
    return this.cred.domain === undefined ? this.cred.user : `${this.cred.domain}\\${this.cred.user}`;
  }

  private endLine(e: ProxyEnd): string {
    return e.kind === "closed" ? `closed by the ${e.by}` : `failed at ${e.stage}: ${e.cause}`;
  }
}

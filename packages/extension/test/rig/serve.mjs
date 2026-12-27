// The desktop's test rig, its server half: the built page (dist/page/) on 127.0.0.1, and for each connection a
// proxy (the core's startProxy) whose way in is openPort for one host of this machine's own list. The rig only;
// never in CI. The password comes from the host's credential through secretFor and goes to the caller in memory,
// never in an argument, an environment, a file or a line printed. Run through `pnpm --filter hostx
// test:desktop-live`, which compiles the core first (this file loads the compiled .build/).
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ext = join(here, "..", "..");
const root = join(ext, "..", "..");
const core = await import(pathToFileURL(join(root, ".build", "packages", "core", "src", "index.js")).href);

const TYPES = { "page.js": "text/javascript", "page.css": "text/css" };

function html(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// The host by name from this machine's list, with its desktop's way in, its credential and its kept fingerprint.
export function desktopOf(name) {
  const site = core.loadSite(process.env, process.platform);
  if (site.list.errors.length > 0) throw new Error(`rig: read the list: ${site.list.errors.length} errors (hostx check)`);
  const host = site.list.hosts.find((h) => h.name === name);
  if (host === undefined) throw new Error(`rig: find the host: no ${name} in the list`);
  if (host.rdp === undefined) throw new Error(`rig: find the host: ${name} has no rdp table`);
  const credName = host.credentials[0];
  const cred = site.list.credentials.find((c) => c.name === credName);
  if (cred === undefined) throw new Error(`rig: find the host: ${name} has no credential`);
  return { site, host, cred, plan: core.portPlan(host, host.rdp.port) };
}

export async function passwordOf(d) {
  return core.secretFor(
    d.cred,
    () => Promise.reject(new Error("the rig asks for no password: store it, or name a command")),
    { host: d.host },
  );
}

// A proxy for one connection: its port and token, and how it ended.
export async function newProxy(d, log = () => {}) {
  const proxy = await core.startProxy({
    open: () => core.openPort(d.plan, { stderr: (t) => log(`way in: ${t.trimEnd()}`) }),
    kept: core.keptFingerprint(d.site.dir, d.host.name),
    keep: (sha) => {
      core.keepFingerprint(d.site.dir, d.host.name, sha);
      log(`kept the certificate's fingerprint of ${d.host.name}: sha256:${sha}`);
    },
  });
  proxy.ended.then((e) => log(`proxy ended: ${JSON.stringify(e)}`));
  return proxy;
}

// The page on a free port of 127.0.0.1. Resolves to { url, close() }.
export async function servePage(d) {
  const dist = join(ext, "dist", "page");
  const files = Object.fromEntries(Object.keys(TYPES).map((f) => [f, readFileSync(join(dist, f))]));
  const template = readFileSync(join(dist, "page.html"), "utf8");
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const source = `http://${req.headers.host}`;
    if (path === "/" || path === "/page.html") {
      const page = template
        .replaceAll("{{source}}", html(source))
        .replaceAll("{{host}}", html(d.host.name))
        .replaceAll("{{scale}}", html(d.host.rdp.size));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(page);
    }
    const name = path.slice(1);
    if (Object.hasOwn(files, name)) {
      res.writeHead(200, { "content-type": TYPES[name], "cache-control": "no-store" });
      return res.end(files[name]);
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}/`, close: () => server.close() };
}

// Alone: serve the page and print its address (a person's look at the page; it connects only when sent `connect`).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const name = process.env.HOSTX_LIVE_HOST;
  if (!name) {
    console.error("rig: serve the page: HOSTX_LIVE_HOST names no host");
    process.exit(2);
  }
  const d = desktopOf(name);
  const page = await servePage(d);
  console.log(page.url);
}

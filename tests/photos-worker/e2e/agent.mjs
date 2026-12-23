// A real home agent, as a process of its own, against the real Workers in
// Cloudflare's runtime. What Jest and Go's tests cannot show: the WebSocket
// through two Workers into a Durable Object, bytes joined between two requests,
// and what happens when the agent is killed or its network goes.
//
//   node tests/photos-worker/e2e/agent.mjs [--case pairing]
//
// Needs Go. Not part of `pnpm test`: see docs/runbook.md.
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer, connect as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ORG, OTHER_ORG, ROOT, world } from "./agent-world.mjs";

const ONLY = process.argv.includes("--case") ? process.argv[process.argv.indexOf("--case") + 1] : null;
const dir = mkdtempSync(join(tmpdir(), "agent-"));
const program = join(dir, "pixelroll-agent");
execFileSync("go", ["build", "-o", program, "."], { cwd: join(ROOT, "apps/agent"), env: { ...process.env, CGO_ENABLED: "0" }, stdio: "inherit" });

export const w = await world();
let checks = 0;
export function ok(cond, what) {
  if (!cond) throw new Error(`FAILED: ${what}`);
  checks++;
  console.log(`  ok  ${what}`);
}
export const until = async (read, what, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited in vain: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

/** One machine: its configuration folder and its process. */
let machines = 0;
export function machine() {
  const home = join(dir, `home-${++machines}`);
  const env = { ...process.env, PIXELROLL_AGENT_DIR: home, HTTPS_PROXY: "", HTTP_PROXY: "", https_proxy: "", http_proxy: "" };
  const m = {
    home, log: "", process: null, exit: null,
    run: async (...args) => (await promisify(execFile)(program, args, { env })).stdout,
    start() {
      const p = spawn(program, ["run", "--verbose"], { env, stdio: ["ignore", "ignore", "pipe"] });
      m.process = p;
      m.exit = new Promise((r) => p.on("exit", (code, signal) => r(code ?? signal)));
      p.stderr.on("data", (d) => (m.log += d));
      return m;
    },
    async stop(signal = "SIGTERM") {
      m.process?.kill(signal);
      return m.exit;
    },
  };
  return m;
}
export const agents = async (opts) => (await w.call("GET", "/storage/agents", undefined, opts))[1].data;
export const online = (id, want = true) => until(async () => (await agents()).find((a) => a.id === id)?.online === want, `agent ${want ? "online" : "offline"}`);
/** Pairs a new machine; `server` is the address it uses. */
export async function paired(name, server = w.api) {
  const [status, body] = await w.call("POST", "/storage/agents:pair", { name });
  if (status !== 201) throw new Error(`pair answered ${status} ${JSON.stringify(body)}`);
  const m = machine();
  await m.run("pair", "--server", server, body.data.code);
  m.id = JSON.parse(readFileSync(join(m.home, "identity.json"), "utf8")).agentId;
  return m;
}
/** A road to the Workers that can be cut (connections end) or go silent (nothing arrives). */
export async function road() {
  const target = new URL(w.api);
  const open = new Set();
  let silent = false;
  const server = createServer((a) => {
    const b = tcp(Number(target.port), target.hostname);
    for (const [from, to] of [[a, b], [b, a]]) {
      open.add(from);
      from.on("data", (d) => silent || to.write(d));
      from.on("close", () => (open.delete(from), to.destroy()));
      from.on("error", () => undefined);
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, cut: () => open.forEach((s) => s.destroy()), silence: (on) => (silent = on), close: () => (server.close(), open.forEach((s) => s.destroy())) };
}

const cases = {
  async pairing() {
    await w.call("POST", "/photos/tenants");
    await w.call("POST", "/photos/tenants", undefined, { who: "usr_other", org: OTHER_ORG });
    ok((await w.call("POST", "/storage/agents:pair", { name: "x" }, { who: "usr_viewer" }))[0] === 403, "someone who only looks cannot pair");
    const [, first] = await w.call("POST", "/storage/agents:pair", { name: "NAS in the cellar" });
    ok(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/.test(first.data.code), "a code to type in");
    const m = machine();
    await m.run("pair", "--server", w.api, first.data.code.toLowerCase().replace("-", " "));
    const file = join(m.home, "identity.json");
    const id = JSON.parse(readFileSync(file, "utf8"));
    ok((statSync(file).mode & 0o777) === 0o600, "only its owner can read the token");
    let again = "";
    try { await machine().run("pair", "--server", w.api, first.data.code); } catch (e) { again = String(e.stderr); }
    ok(/does not work/.test(again), "the code works once");
    const rows = JSON.stringify([(await w.control.prepare("SELECT * FROM home_agent").all()).results, (await w.control.prepare("SELECT * FROM home_agent_code").all()).results]);
    ok(!rows.includes(id.token) && !rows.includes(id.token.slice(-43)) && !rows.includes(first.data.code), "our side has neither the token nor the code");
    m.start();
    await online(id.agentId);
    const [a] = await agents();
    ok(a.name === "NAS in the cellar" && a.version === "0.0.0-dev" && a.system === "linux-amd64" && a.lastSeenAt, `it is there, with its version: ${JSON.stringify(a)}`);
    ok((await agents({ who: "usr_other", org: OTHER_ORG })).length === 0, "another workspace does not see it");
    ok((await w.call("DELETE", `/storage/agents/${a.id}`, undefined, { who: "usr_other", org: OTHER_ORG }))[0] === 404, "nor can it revoke it");
    const with_ = (token, path = "/v1/agents/streams/00000000-0000-0000-0000-000000000000") => fetch(w.api + path, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);
    ok((await with_(id.token)) === 404 && (await with_(id.token.slice(0, -1) + (id.token.endsWith("A") ? "B" : "A"))) === 401, "a token that is nearly right is refused");

    // Killed, and started again.
    await m.stop("SIGKILL");
    await online(a.id, false);
    m.start();
    await online(a.id);
    ok(true, "killed and started again, it comes back");

    // A second copy takes over, and the first stops for good.
    const log = m.log.length;
    const second = spawn(program, ["run"], { env: { ...process.env, PIXELROLL_AGENT_DIR: m.home, HTTP_PROXY: "", http_proxy: "" }, stdio: "ignore" });
    ok((await m.exit) === 0 && /second time/.test(m.log.slice(log)), "of two copies the older stops, and does not push back");
    second.kill();
    await new Promise((r) => second.on("exit", r));
    m.start();
    await online(a.id);

    const began = Date.now();
    ok((await w.call("DELETE", `/storage/agents/${a.id}`))[0] === 200, "revoked");
    ok((await m.exit) === 0 && Date.now() - began < 5000, `its channel closed after ${Date.now() - began} ms, and it stopped`);
    ok((await with_(id.token)) === 401, "its token opens nothing any more");
    m.start();
    await until(() => /does not know this agent/.test(m.log), "refused");
    ok((await agents()).length === 0, "and it is gone from the list");
    await m.stop();
    ok(!m.log.includes(id.token) && !m.log.includes("pra_"), "the token is in no log line");
  },

  async network() {
    await w.call("POST", "/photos/tenants");
    const r = await road();
    const m = (await paired("Laptop", r.url)).start();
    await online(m.id);
    r.cut();
    await until(() => (m.log.match(/connected" server|msg=connected/g) ?? []).length >= 2, "connected again");
    await online(m.id);
    ok(true, "cut off, it connects again");
    r.silence(true);
    const began = Date.now();
    // Its own ping is every 25 seconds and may take 20 to be missed.
    await until(() => /went silent/.test(m.log), "noticed", 60_000);
    ok(true, `on a dead line it gives up after ${Math.round((Date.now() - began) / 1000)} s`);
    r.silence(false);
    r.cut();
    await online(m.id);
    await m.run("unpair");
    ok((await m.exit) === 0 && (await agents()).every((a) => a.id !== m.id), "unpaired on the machine, it is gone in PixelRoll too");
    r.close();
  },
};

let status = 0;
try {
  for (const [name, run] of Object.entries(cases)) {
    if (ONLY && ONLY !== name) continue;
    console.log(name);
    const began = Date.now();
    await run();
    console.log(`  (${((Date.now() - began) / 1000).toFixed(1)} s)`);
  }
  console.log(`${checks} checks passed`);
} catch (err) {
  console.error(err);
  status = 1;
}
await w.close();
process.exit(status);

// A real home agent, as a process of its own, against the real Workers in
// Cloudflare's runtime. What Jest and Go's tests cannot show: the WebSocket
// through two Workers into a Durable Object, bytes joined between two requests,
// and what happens when the agent is killed or its network goes.
//
//   node tests/photos-worker/e2e/agent.mjs [--case pairing|cut|network|storage|large|ml|video]
//
// Needs Go. Not part of `pnpm test`: see docs/runbook.md.
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomFillSync } from "node:crypto";
import { mkdirSync, mkdtempSync, openAsBlob, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as http } from "node:http";
import { createServer, connect as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ORG, OTHER_ORG, ROOT, load, world } from "./agent-world.mjs";
import { openssh, PASSWORD, samba } from "./home-servers.mjs";

const ONLY = process.argv.includes("--case") ? process.argv[process.argv.indexOf("--case") + 1] : null;
const dir = mkdtempSync(join(tmpdir(), "agent-"));
// Gigabytes, some of it. Kept after a failure, to be looked at.
process.on("exit", (code) => code || rmSync(dir, { recursive: true, force: true }));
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
    await new Promise((r) => setTimeout(r, 400));
  }
};

/** One machine: its configuration folder and its process. */
let machines = 0;
export function machine() {
  const home = join(dir, `home-${++machines}`);
  const env = { ...process.env, PIXELROLL_AGENT_DIR: home, PIXELROLL_AGENT_PASSWORD: PASSWORD, HTTPS_PROXY: "", HTTP_PROXY: "", https_proxy: "", http_proxy: "" };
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
// The edge lets one person ask sixty times a minute; until() asks again.
export const agents = async (opts) => (await w.call("GET", "/storage/agents", undefined, opts))[1]?.data ?? [];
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

/** storage-hub-worker's own link and the adapter, for this process. */
const tools = () => load(`export { agentLink } from "./apps/storage-hub-worker/src/agent-link.ts"; export { HomeAgentAdapter, writeStream } from "./packages/storage-adapters/src/index.ts"; export { conformanceChecks } from "./packages/storage-adapters/src/conformance.ts"; export { faceSample } from "./apps/photos-worker/src/ai/samples.ts"; export { PixelRoll } from "./packages/sdk/src/index.ts"; export { fileSource, uploadFile } from "./packages/upload-client/src/index.ts";`);
/** Every file in a folder but the agent's own mark. */
const filesIn = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== ".pixelroll-folder").map((e) => join(e.parentPath, e.name).slice(d.length + 1));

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

  /** Bytes that are on their way when an agent is revoked, or that never end. The agent is this script, so that it can misbehave. */
  async cut() {
    await w.call("POST", "/photos/tenants");
    const { agentLink } = await tools();
    const ns = await w.mf.getDurableObjectNamespace("AGENT_SESSION", "hub");
    const [, { data: { code } }] = await w.call("POST", "/storage/agents:pair", { name: "Bad" });
    const { data: a } = await (await fetch(`${w.api}/v1/agents:pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, version: "1.0.0", system: "linux-amd64" }) })).json();
    const headers = { authorization: `Bearer ${a.token}` };
    const ws = new WebSocket(`${w.api.replace("http", "ws")}/v1/agents/channel`, { headers });
    const work = [];
    ws.onmessage = (m) => { const x = JSON.parse(m.data); if (x.type === "work") work.push(x.id); };
    await new Promise((go, no) => { ws.onopen = go; ws.onerror = no; });
    ws.send(JSON.stringify({ type: "hello", protocol: 1, version: "1.0.0", system: "linux-amd64", folders: [], ml: false, transcode: false }));
    await online(a.agentId);
    const link = agentLink(ns, a.agentId);
    /**
     * Sends a chunk now and then for ever; answers what whoever asked got, and when that ended.
     * Between Workers a stream that breaks can look like one that ended, which is why the
     * adapter compares the length and the checksum of every piece.
     */
    const drip = async (opts, every = 100) => {
      const n = work.length;
      const asked = link.work("file.read", {}, opts);
      await until(() => work.length > n, "work");
      const stop = new AbortController();
      const body = new ReadableStream({ async pull(c) { await new Promise((r) => setTimeout(r, every)); c.enqueue(new Uint8Array(1000)); } });
      const put = fetch(`${w.api}/v1/agents/streams/${work.at(-1)}`, { method: "PUT", headers, body, duplex: "half", signal: stop.signal }).then((r) => r.status, () => "cut");
      const from = (await asked).bytes.getReader();
      let got = (await from.read()).value.length;
      const end = (async () => { try { for (let r = await from.read(); !r.done; r = await from.read()) got += r.value.length; return "whole"; } catch { return "cut"; } })();
      return { end: Promise.race([end, new Promise((r) => setTimeout(r, 8000, "still going"))]), put: Promise.race([put, new Promise((r) => setTimeout(r, 8000, "still going"))]), got: () => got, close: () => stop.abort() };
    };
    const slow = await drip({ timeoutMs: 1500 });
    ok((await slow.end) !== "still going", "an answer that never ends is cut when its time is up");
    slow.close();
    const much = await drip({ timeoutMs: 20_000, maxBytes: 5000 }, 1);
    ok((await much.end) !== "still going" && much.got() <= 5000, `an answer longer than was asked for is cut, after ${much.got()} of 5000 bytes`);
    much.close();
    const going = await drip({ timeoutMs: 60_000 });
    const began = Date.now();
    await w.call("DELETE", `/storage/agents/${a.agentId}`);
    ok((await going.end) !== "still going" && Date.now() - began < 5000 && (await going.put) !== 204, `revoked, its bytes on their way are cut within ${Date.now() - began} ms`);
    going.close();
    ws.close();
  },

  /** The conformance suite of the storage adapters, through the real agent, on every kind of folder there is here. */
  async storage() {
    await w.call("POST", "/photos/tenants");
    const { agentLink, HomeAgentAdapter, conformanceChecks } = await tools();
    const ns = await w.mf.getDurableObjectNamespace("AGENT_SESSION", "hub");
    const local = join(dir, "disk");
    mkdirSync(local);
    const m = await paired("NAS");
    const places = { local: { files: local, add: [local] }, samba: await samba(), openssh: await openssh() };
    for (const [name, p] of Object.entries(places)) if (p) await m.run("folder", "add", name, ...p.add);
    m.start();
    await online(m.id);
    const row = (await agents()).find((a) => a.id === m.id);
    ok(row.folders.length === Object.values(places).filter(Boolean).length && !JSON.stringify(row).includes(local) && !JSON.stringify(row).includes("127.0.0.1"), `PixelRoll knows the folders' names and nothing more: ${JSON.stringify(row.folders)}`);
    for (const [name, p] of Object.entries(places)) {
      if (!p) { console.log(`  --  ${name} is not installed: not tested`); continue; }
      const link = agentLink(ns, m.id);
      const a = new HomeAgentAdapter({ link, folder: name, rootPath: "pixelroll" });
      const denied = new HomeAgentAdapter({ link: { work: async () => ({ ok: false, code: "revoked", message: "revoked" }) }, folder: "elsewhere" });
      const began = Date.now();
      const checks = conformanceChecks(a, { denied });
      for (const c of checks) await c.run().catch((err) => { throw new Error(`${name}: ${c.name}: ${err.message}`); });
      ok(filesIn(p.files).length === 0, `${name}: ${checks.length} conformance checks in ${((Date.now() - began) / 1000).toFixed(1)} s, and nothing left behind`);
    }

    // As people do it: two folders at home as connections, and a photo with a copy on each.
    const names = Object.keys(places).filter((n) => places[n]).slice(0, 2);
    const cons = [];
    for (const folder of names) {
      const [status, body] = await w.call("POST", "/storage/connections", { provider: "home-agent", agentId: m.id, folder, label: folder });
      ok(status === 201 && body.data.tier === "cold" && body.data.rootPath === `${folder}/pixelroll`, `connection on ${folder}: ${status} ${JSON.stringify(body.error ?? body.data.rootPath)}`);
      cons.push(body.data);
    }
    ok((await w.call("POST", "/storage/connections", { provider: "home-agent", agentId: m.id, folder: names[0], rootPath: "pixelroll/more" }))[0] === 409, "one place is one connection");
    const other = await paired("Laptop");
    await other.run("folder", "add", "mine", local, "--with-files");
    other.start();
    await online(other.id);
    const [again, said] = await w.call("POST", "/storage/connections", { provider: "home-agent", agentId: other.id, folder: "mine", rootPath: "elsewhere" });
    ok(again === 409 && said.error.code === "same_place", "the same folder through another computer is not a second place");
    await other.stop();
    await w.call("POST", "/photos/tenants", undefined, { who: "usr_other", org: OTHER_ORG });
    ok((await w.call("POST", "/storage/connections", { provider: "home-agent", agentId: m.id, folder: names[0] }, { who: "usr_other", org: OTHER_ORG }))[0] === 400, "another workspace cannot use this agent");
    const photo = readFileSync(join(ROOT, "tests/photos-worker/e2e/photo.jpg"));
    const [, { data: { libraries } }] = await w.call("POST", "/photos/tenants");
    const up = await fetch(`${w.api}/v1/organizations/${ORG}/photos/libraries/${libraries[0].id}/assets`, { method: "POST", headers: { authorization: "Bearer usr_owner", "content-type": "image/jpeg", "x-pixelroll-filename": "home.jpg" }, body: photo });
    const { data: { asset } } = await up.json();
    ok(asset.copies.verified === names.length, `a photo has ${asset.copies.verified} copies at home`);
    const original = async () => fetch(`${w.api}/v1/organizations/${ORG}/photos/assets/${asset.id}/original`, { headers: { authorization: "Bearer usr_owner" } });
    ok(Buffer.from(await (await original()).arrayBuffer()).equals(photo), "and comes back byte for byte");
    ok(names.every((n) => filesIn(places[n].files).some((f) => readFileSync(join(places[n].files, f)).equals(photo))), "it is an ordinary file in each folder");

    // The machine is off: nothing is lost, and it is used again as soon as it is back.
    await m.stop();
    await online(m.id, false);
    ok((await original()).status !== 200, "while the machine is off, the photo cannot be read");
    for (let i = 0; i < 6; i++) await w.call("POST", `/storage/connections/${cons[0].id}:probe`);
    m.start();
    await online(m.id);
    ok(Buffer.from(await (await original()).arrayBuffer()).equals(photo), "back again, it is read at once");
    ok((await w.call("DELETE", `/storage/agents/${m.id}`))[0] === 200 && (await m.exit) === 0 && (await original()).status !== 200, "revoked, it gives nothing any more");
    ok(names.every((n) => filesIn(places[n].files).length === 1), "and the files are still the user's");
    for (const p of Object.values(places)) p?.stop?.();
  },

  /** Faces, with an Immich machine-learning server that only the agent can reach: a real one at ML_URL, or else one that answers as a real one did. */
  async ml() {
    const [, { data: { libraries: [{ id: library }] } }] = await w.call("POST", "/photos/tenants");
    let url = process.env.ML_URL;
    let asked = 0;
    let fake = null;
    if (!url) {
      const answers = Object.fromEntries(["faces", "ocr"].map((n) => [n, readFileSync(join(ROOT, `tests/photos-worker/src/fixtures/immich-ml-${n}.json`))]));
      fake = http((req, res) => {
        if (req.url === "/ping") return res.end("pong");
        const parts = [];
        req.on("data", (d) => parts.push(d));
        req.on("end", () => (asked++, res.setHeader("content-type", "application/json"), res.end(answers[Buffer.concat(parts).includes("facial-recognition") ? "faces" : "ocr"])));
      });
      await new Promise((r) => fake.listen(0, "127.0.0.1", r));
      url = `http://127.0.0.1:${fake.address().port}`;
    }
    console.log(`  --  the machine-learning server is ${fake ? "a stand-in with a real one's answers" : `real, at ${url}`}`);
    const { faceSample } = await tools();
    const local = join(dir, "ml-disk");
    mkdirSync(local);
    const m = await paired("GPU");
    await m.run("folder", "add", "disk", local);
    m.start();
    await online(m.id);
    ok((await w.call("POST", "/storage/connections", { provider: "home-agent", agentId: m.id, folder: "disk" }))[0] === 201, "a folder for the photos");
    const connect = () => w.call("POST", "/photos/ai/connections", { provider: "immich-ml-home", label: "My GPU", fields: { agentId: m.id } });
    const [no, why] = await connect();
    ok(no === 400 && /ml set/.test(why.error.message), `without a server it says what to do: ${why.error.message}`);
    // The running agent takes the new setting by itself.
    await m.run("ml", "set", url);
    await until(async () => (await agents()).some((a) => a.id === m.id && a.ml && a.online), "ml");
    const [status, made] = await connect();
    ok(status === 201 && made.data.tasks.faces.ok && made.data.tasks.ocr.ok, `the server passes the checks through the agent: ${JSON.stringify(made.data?.tasks ?? made)}`);
    ok(!JSON.stringify(made).includes(url) && !JSON.stringify(made).includes("127.0.0.1"), "and PixelRoll does not learn its address");
    const cid = made.data.id;
    const [set, lib] = await w.call("PUT", `/photos/libraries/${library}/ai`, { optedIn: true, routes: { faces: [cid] }, acknowledged: [cid] });
    ok(set === 200 && lib.data.features.faces, "faces are on for the library");
    const add = async (name, photo) => (await (await fetch(`${w.api}/v1/organizations/${ORG}/photos/libraries/${library}/assets`, { method: "POST", headers: { authorization: "Bearer usr_owner", "content-type": "image/jpeg", "x-pixelroll-filename": name }, body: photo })).json()).data.asset.id;
    const asset = await add("face.jpg", faceSample());
    const faces = (id) => w.call("GET", `/photos/assets/${id}/faces`).then(([, b]) => (b.data?.faces ?? b.data ?? []));
    const found = await until(async () => { const f = await faces(asset); return f.length ? f : null; }, "a face", 60_000);
    ok(found.length >= 1, `a photo's face was found at home: ${found.length}`);
    const progress = async () => (await w.call("GET", `/photos/libraries/${library}/ai`))[1].data.progress.faces;

    // The machine goes: photos wait. A new one is stored elsewhere, so only the model is away.
    await m.run("ml", "off");
    await until(async () => { const a = (await agents()).find((x) => x.id === m.id); return a?.online && !a.ml; }, "ml off");
    // The same picture with something behind its end is another file.
    const second = await add("face2.jpg", Buffer.concat([faceSample(), Buffer.from("2")]));
    await until(async () => (await w.call("GET", `/photos/assets/${second}`))[1].data.width, "its preview", 30_000);
    await new Promise((r) => setTimeout(r, 3000));
    const p = await progress();
    ok(p.queued === 1 && p.failed === 0 && (await faces(second)).length === 0, `without the server the photo waits: ${JSON.stringify(p)}`);
    await m.run("ml", "set", url);
    await until(async () => { const a = (await agents()).find((x) => x.id === m.id); return a?.online && a.ml; }, "ml on");
    await w.call("POST", `/photos/ai/connections/${cid}:probe`);
    await until(async () => (await faces(second)).length > 0, "the second face", 60_000);
    ok((await progress()).queued === 0, "and is done when it is back");
    if (fake) ok(asked > 3, `the server was asked ${asked} times`);
    ok((await w.call("DELETE", `/storage/agents/${m.id}`))[0] === 200 && (await m.exit) === 0, "revoked");
    const after = (await w.call("POST", `/photos/ai/connections/${cid}:probe`))[1].data;
    ok(!after.tasks.faces.ok && after.tripped === "auth", `then it can do nothing more: ${after.tasks.faces.error}`);
    fake?.close();
  },

  /** A video of VIDEO_MB (2048) with a place in it: stored at home, a picture and a playable copy made at home, and an agent that is killed half way. */
  async video() {
    const [, { data: { libraries: [{ id: library }] } }] = await w.call("POST", "/photos/tenants");
    const { PixelRoll, fileSource, uploadFile } = await tools();
    const mb = Number(process.env.VIDEO_MB ?? 2048);
    const file = join(dir, "holiday.mp4");
    const ten = join(dir, "ten.mp4");
    const ff = (...a) => promisify(execFile)("ffmpeg", ["-v", "error", "-y", ...a]);
    const mbit = 160;
    await ff("-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=10,noise=alls=60:allf=t", "-f", "lavfi", "-i", "sine=duration=10", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", `${mbit}M`, "-minrate", `${mbit}M`, "-maxrate", `${mbit}M`, "-bufsize", `${mbit}M`, "-x264-params", "nal-hrd=cbr", "-pix_fmt", "yuv420p", "-c:a", "aac", ten);
    await ff("-stream_loop", String(Math.ceil((mb * 1024 * 1024) / statSync(ten).size) - 1), "-i", ten, "-c", "copy", "-metadata", "location=+48.8584+002.2945/", "-movflags", "+use_metadata_tags", file);
    const size = statSync(file).size;
    ok(size > mb * 1e6, `a video of ${Math.round(size / 1024 / 1024)} MB, generated here`);
    const local = join(dir, "videos");
    mkdirSync(local);
    const m = await paired("Desktop");
    await m.run("folder", "add", "disk", local);
    m.start();
    await online(m.id);
    ok((await w.call("POST", "/storage/connections", { provider: "home-agent", agentId: m.id, folder: "disk" }))[0] === 201, "a folder for it");
    let began = Date.now();
    const sdk = new PixelRoll({ baseUrl: w.api, auth: { kind: "bearer", token: "usr_owner" } });
    const { asset } = await uploadFile(sdk.photoUploads, fileSource(new File([await openAsBlob(file)], "holiday.mp4", { type: "video/mp4" })), { orgId: ORG, libraryId: library });
    ok(asset.id && statSync(join(local, filesIn(local)[0])).size === size, `uploaded to the folder at home in ${Math.round((Date.now() - began) / 1000)} s`);
    const detail = async () => (await w.call("GET", `/photos/assets/${asset.id}`))[1].data;
    const jobs = async () => (await w.call("GET", "/photos/jobs"))[1].data.largeVideos;
    await until(async () => (await jobs()).waiting === 1, "the job", 60_000);
    ok(true, "it waits for an agent that works on videos");
    const part = async (p) => fetch(`${w.api}/v1/organizations/${ORG}/photos/assets/${asset.id}/${p}`, { headers: { authorization: "Bearer usr_owner" } });

    // Taken up, and killed in the middle.
    const work = join(dir, "work");
    mkdirSync(work);
    await m.run("transcode", "on", "--work-dir", work);
    await until(() => /working on a video/.test(m.log), "the video to be taken up", 60_000);
    await until(() => readdirSync(work, { recursive: true }).some((f) => String(f).endsWith("play.mp4")), "ffmpeg", 100_000);
    const before = (await w.control.prepare("SELECT shard_id FROM photos_tenant WHERE org_id = ?").bind(ORG).first()).shard_id;
    const db = await w.mf.getD1Database(`DB_IDX_0${before}`, "photos");
    await m.stop("SIGKILL");
    await new Promise((r) => setTimeout(r, 1500));
    ok(!execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }).includes(work), "killed, it leaves no ffmpeg running");
    const row = await db.prepare("SELECT state, attempts FROM photos_media_job WHERE asset_id = ?").bind(asset.id).first();
    ok(row.state === "running" && row.attempts === 1, "its job is on a lease");
    // Fifteen minutes later.
    await db.prepare("UPDATE photos_media_job SET lease_until = 1 WHERE asset_id = ?").bind(asset.id).run();
    began = Date.now();
    m.start();
    await until(async () => (await jobs()).waiting === 0 && (await db.prepare("SELECT count(*) AS n FROM photos_media_job").first()).n === 0, "the video", 200_000);
    ok(true, `the next agent does it, in ${Math.round((Date.now() - began) / 1000)} s`);
    const d = await detail();
    const [thumb, preview, play] = await Promise.all(["thumbnail", "preview", "playback"].map(async (p) => { const r = await part(p); return { type: r.headers.get("content-type"), bytes: Buffer.from(await r.arrayBuffer()) }; }));
    ok(/^image\/(webp|jpeg|avif)/.test(thumb.type) && thumb.bytes.length > 1000 && preview.bytes.length > thumb.bytes.length, `a real thumbnail and preview: ${thumb.type}, ${thumb.bytes.length} and ${preview.bytes.length} bytes`);
    const copy = join(dir, "copy.mp4");
    writeFileSync(copy, play.bytes);
    const said = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:format_tags:stream=codec_name,width,height", "-of", "compact", copy], { encoding: "utf8" });
    ok(play.bytes.length < 95 * 1024 * 1024 && /h264/.test(said) && /width=1280\|height=720/.test(said) && !play.bytes.includes("48.8584"), `a copy that plays everywhere, ${Math.round(play.bytes.length / 1024 / 1024)} MB, without the place: ${said.trim().replace(/\n/g, " ")}`);
    ok(d.kind === "video" && readdirSync(work, { recursive: true }).length <= 1, "and nothing left in the folder it worked in");
    await m.stop();
  },

  /** 2 GB each way, and an agent that is killed in the middle. */
  async large() {
    await w.call("POST", "/photos/tenants");
    const { agentLink, HomeAgentAdapter, writeStream } = await tools();
    const ns = await w.mf.getDurableObjectNamespace("AGENT_SESSION", "hub");
    const local = join(dir, "large");
    mkdirSync(local);
    const m = await paired("Tower");
    await m.run("folder", "add", "disk", local);
    m.start();
    await online(m.id);
    const a = new HomeAgentAdapter({ link: agentLink(ns, m.id), folder: "disk", rootPath: "pixelroll" });
    const size = 2 * 1024 ** 3 + 12_345;
    const block = randomFillSync(new Uint8Array(1024 * 1024));
    const source = (n) => { let at = 0; return new ReadableStream({ pull(c) { if (at >= n) return c.close(); block[0] = (at / block.length) & 255; const b = block.slice(0, Math.min(block.length, n - at)); at += b.length; c.enqueue(b); } }); };
    const rss = () => Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${m.process.pid}/status`, "utf8"))[1]) / 1024;
    let peak = 0;
    const watch = setInterval(() => { try { peak = Math.max(peak, rss()); } catch { /* it was stopped */ } }, 200);
    let began = Date.now();
    const wrote = await writeStream(a, "v.mp4", source(size), { sizeBytes: size, contentType: "video/mp4" });
    ok(wrote.proven === true, `2 GB to the folder in ${Math.round((Date.now() - began) / 1000)} s, proven by its checksum`);
    began = Date.now();
    const h = createHash("sha256");
    for await (const b of (await a.get(wrote.stored.path)).body) h.update(b);
    ok(h.digest("hex") === wrote.sha256, `and back in ${Math.round((Date.now() - began) / 1000)} s, the same`);
    ok(peak < 300, `the agent used at most ${Math.round(peak)} MB of memory`);
    clearInterval(watch);

    const cut = writeStream(a, "cut.mp4", source(size), { sizeBytes: size, contentType: "video/mp4" }).then(() => "finished", (e) => e.code);
    await until(() => filesIn(local).some((f) => f.endsWith(".pxr-part") && statSync(join(local, f)).size > 50e6), "a file on its way");
    await m.stop("SIGKILL");
    ok((await cut) === "unavailable" && filesIn(local).filter((f) => !f.endsWith(".pxr-part")).join() === "pixelroll/v.mp4", "killed in the middle, it leaves no half file under a real name");

    // An upload that goes on after the agent was killed.
    m.start();
    await online(m.id);
    let u = await a.resumable.open("on.mp4", { sizeBytes: 40e6, contentType: "video/mp4" });
    const body = randomFillSync(new Uint8Array(40e6));
    await a.resumable.append(u, 0, body.subarray(0, u.partBytes));
    await m.stop("SIGKILL");
    m.start();
    await online(m.id);
    for (let at = (await a.resumable.held(u)).bytes; at < body.length; at += u.partBytes) u = await a.resumable.append(u, at, body.subarray(at, at + u.partBytes));
    const done = await a.resumable.finish(u);
    ok(done.providerChecksum === createHash("sha256").update(body).digest("hex"), "an upload goes on after the agent was killed");
    await m.stop();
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

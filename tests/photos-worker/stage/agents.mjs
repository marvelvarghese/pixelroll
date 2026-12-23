#!/usr/bin/env node
// A real home agent against stage (home-agent PXG-2, PXG-5), as one signed-in person.
//
//   API_URL=https://… node tests/photos-worker/stage/agents.mjs
//
// Signs in the same stage test user as groups.mjs, builds the agent, pairs it from
// this machine and offers it an empty folder. Where no storage is connected it adds
// that folder as storage, which writes, finds and deletes a file through the agent,
// and removes it again. Whatever happens, it ends with the agent revoked and
// nothing left. Exits 1 when a check fails. Needs Go.
// With OUTSIDE_ONLY=1 it signs nobody in, and asks only what must be closed: so it runs on prod too.
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const API = (process.env.API_URL ?? "").replace(/\/+$/, "");
const EMAIL = process.env.TEST_EMAIL ?? "ci-immich-conformance@pixelroll.test";
if (!API) {
  console.error("API_URL is required");
  process.exit(2);
}
let failed = 0;
const say = (ok, what, more = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✕"} ${what}${ok ? "" : ` ${more}`}`);
};
async function call(method, path, { token, body, headers } = {}) {
  const res = await fetch(`${API}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const expect = (r, status, what, code) => say(r.status === status && (!code || r.json?.error?.code === code) && !/^Route not found/.test(r.json?.error?.message ?? ""), `${what} → ${r.status}`, JSON.stringify(r.json)?.slice(0, 300));
const until = async (read, ms = 40_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 3000))) if (await read()) return true;
  return false;
};

const ghost = `pra_${"0".repeat(26)}_${"A".repeat(43)}`;
for (const [what, token] of [["nobody", undefined], ["an unknown token", ghost]]) {
  expect(await call("GET", "/v1/agents/channel", { token }), 401, `the channel, ${what}`);
  expect(await call("GET", "/v1/agents/streams/00000000-0000-4000-8000-000000000000", { token }), 401, `a stream, ${what}`);
  expect(await call("POST", "/v1/agents/media-jobs:claim", { token, body: {} }), 401, `a video job, ${what}`);
}
const inside = await call("GET", "/v1/agents/check", { token: ghost });
say([401, 404].includes(inside.status), `whose token it is, is not told outside → ${inside.status}`);
const wrong = await call("POST", "/v1/agents:pair", { body: { code: "00000-00000", version: "0", system: "linux-amd64" } });
say(wrong.status >= 400 && wrong.status < 500 && wrong.status !== 404, `a code that was never given → ${wrong.status} ${wrong.json?.error?.code}`, JSON.stringify(wrong.json));

if (process.env.OUTSIDE_ONLY !== "1") {
  const start = await call("POST", "/v1/auth/login/start", { body: { email: EMAIL } });
  const code = start.json?.data?.delivery?.code;
  if (!code) throw new Error(`no login code came back (status ${start.status}): this runs on stage only`);
  const done = await call("POST", "/v1/auth/login/complete", { body: { challengeId: start.json.data.challengeId, code } });
  const token = done.json?.data?.accessToken ?? done.json?.data?.token ?? done.json?.data?.session?.token;
  const org = (await call("GET", "/v1/organizations", { token })).json?.data?.organizations?.[0]?.id;
  if (!token || !org) throw new Error("the test user has no session or no workspace");
  const ask = (method, path, body) => call(method, `/v1/organizations/${org}${path}`, { token, body });

  const dir = mkdtempSync(join(tmpdir(), "agent-stage-"));
  const [program, home, files] = [join(dir, "pixelroll-agent"), join(dir, "home"), join(dir, "files")];
  mkdirSync(files);
  execFileSync("go", ["build", "-o", program, "."], { cwd: resolve(dirname(fileURLToPath(import.meta.url)), "../../../apps/agent"), env: { ...process.env, CGO_ENABLED: "0" }, stdio: "inherit" });
  const env = { ...process.env, PIXELROLL_AGENT_DIR: home };
  const run = async (...a) => (await promisify(execFile)(program, a, { env })).stdout;
  let [id, con, agent, exit, log] = [null, null, null, null, ""];
  const go = () => {
    agent = spawn(program, ["run", "--verbose"], { env, stdio: ["ignore", "ignore", "pipe"] });
    exit = new Promise((r) => agent.on("exit", (c, s) => r(c ?? s)));
    agent.stderr.on("data", (d) => (log += d));
  };
  const mine = async () => (await ask("GET", "/storage/agents")).json?.data?.find((a) => a.id === id);
  try {
    const pair = await ask("POST", "/storage/agents:pair", { name: "Stage check" });
    expect(pair, 201, "a pairing code");
    await run("pair", "--server", API, pair.json.data.code);
    const identity = join(home, "identity.json");
    id = JSON.parse(readFileSync(identity, "utf8")).agentId;
    say(/^agt_/.test(id) && (statSync(identity).mode & 0o077) === 0, "paired; only its owner can read the token");
    const again = await call("POST", "/v1/agents:pair", { body: { code: pair.json.data.code, version: "0", system: "linux-amd64" } });
    say(again.status >= 400 && again.status < 500, `the code works once → ${again.status}`);
    await run("folder", "add", "files", files);
    go();
    say(await until(async () => (await mine())?.online), "it is there", log.slice(-400));
    const seen = await mine();
    say(seen?.folders?.[0]?.name === "files", `with its folder: ${JSON.stringify(seen?.folders)}`);
    agent.kill("SIGKILL");
    await exit;
    go();
    say(await until(async () => (await mine())?.online), "killed and started again, it is there");

    const there = (await ask("GET", "/storage/connections")).json?.data ?? [];
    if (there.length) console.log(`- ${there.length} storage connections are there: none is added`);
    else {
      const added = await ask("POST", "/storage/connections", { provider: "home-agent", agentId: id, folder: "files", label: "Stage check" });
      expect(added, 201, "its folder is storage, tried out by writing, finding and deleting a file");
      con = added.json?.data?.id ?? null;
      const twice = await ask("POST", "/storage/connections", { provider: "home-agent", agentId: id, folder: "files", label: "Stage check 2", role: "backup" });
      expect(twice, 409, "the same folder twice", "same_place");
      const left = readdirSync(files, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
      say(left.every((n) => n === ".pixelroll-folder"), `nothing but the agent's own mark is in it: ${left}`);
    }
  } finally {
    if (con) {
      let gone;
      // Just after a write it says to try again in a minute.
      await until(async () => (gone = await ask("DELETE", `/storage/connections/${con}`)).status < 300, 240_000);
      say(gone.status < 300, `the storage is removed → ${gone.status}`, `${con} IS STILL THERE ${JSON.stringify(gone.json)}`);
    }
    if (id) {
      const revoked = await ask("DELETE", `/storage/agents/${id}`);
      say(revoked.status < 300, `the agent is revoked → ${revoked.status}`, `${id} IS STILL THERE`);
      const began = Date.now();
      const stopped = agent ? await Promise.race([exit.then(() => true), new Promise((r) => setTimeout(r, 60_000, false))]) : true;
      say(stopped, `and stopped by itself after ${Date.now() - began} ms`);
      const { token: old } = JSON.parse(readFileSync(join(home, "identity.json"), "utf8"));
      if (old) {
        expect(await call("GET", "/v1/agents/channel", { token: old }), 401, "its token opens nothing any more");
        say(!log.includes(old), "the token is in no log line");
      }
      say(!(await mine()), "it is gone from the list");
    }
    agent?.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);

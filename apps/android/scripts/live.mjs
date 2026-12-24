#!/usr/bin/env node
// The app's engine against this repository's own server, on SQLite: signing in
// with api-edge and identity-worker, photos with the console's local server.
// It runs engine's and app's Live…Test, which are skipped without it.
//
//   node scripts/live.mjs
//
// It needs node_modules at the repository's root, and what a Gradle build needs.

import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const ROOT = here("../../..");
const { build } = createRequire(`${ROOT}/packages/cli/package.json`)("esbuild");
const out = here(`../build/live.${process.pid}.mjs`);
await build({
  stdin: {
    resolveDir: ROOT,
    loader: "ts",
    contents: `
      import { readFileSync } from "node:fs";
      import { DatabaseSync } from "node:sqlite";
      import { manifest } from "./packages/db/src/manifest";
      import { route } from "./apps/identity-worker/src/router";
      import edge from "./apps/api-edge/src/index";
      export function make(root) {
        const db = new DatabaseSync(":memory:");
        for (const m of manifest.migrations.filter((x) => x.context === "control" || x.context === "identity")) db.exec(readFileSync(root + "/packages/db/src/migrations/" + m.path, "utf8"));
        const PLATFORM_DB = { prepare(sql) { let b = []; const s = { bind: (...v) => ((b = v), s), all: async () => ({ results: db.prepare(sql).all(...b), success: true }) }; return s; } };
        const IDENTITY_WORKER = { fetch: (u, i) => route(new Request(u, { ...i, duplex: "half" }), { ENVIRONMENT: "local", DEBUG_DELIVERY: "true", PLATFORM_DB }) };
        const MEMBERSHIP_WORKER = { fetch: async () => Response.json({ data: { organizations: [{ id: "org_1", name: "Home", slug: "home" }] }, meta: { requestId: "r", cursor: null } }) };
        return (request) => edge.fetch(request, { ENVIRONMENT: "local", IDENTITY_WORKER, MEMBERSHIP_WORKER });
      }`,
  },
  outfile: out, bundle: true, platform: "node", format: "esm", target: "node22", tsconfig: `${ROOT}/tests/photos-worker/tsconfig.json`, logLevel: "error",
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
});

// The edge remembers for 30 seconds whose a token is; "/__test/later" is those 30 seconds.
const remembered = new Map();
globalThis.caches = { default: { match: async (k) => remembered.get(k)?.clone(), put: async (k, r) => void remembered.set(k, r), delete: async (k) => remembered.delete(k) } };
const { make } = await import(out);
rmSync(out);
const answer = make(ROOT);
let cuts = 0;
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (req.url === "/__test/later") { remembered.clear(); return res.end("{}"); }
  if (req.url === "/__test/cut") { cuts++; return res.end("{}"); }
  const body = Buffer.concat(chunks);
  const r = await answer(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, ...(body.length ? { body } : {}) }));
  // It took effect, and nobody hears of it.
  if (cuts && req.url === "/v1/auth/devices:renew") { cuts--; return req.socket.destroy(); }
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
/** The photos' real Workers: many photos as rows, and few real ones with places, cameras and a video, for Search. */
const [PHOTOS, SCENE] = [8797, 8798];
const photos = [["large", PHOTOS], ["demo", SCENE]].map(([scene, port]) =>
  spawn("node", ["tests/photos-worker/console-stack.mjs"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, SCENE: scene, PHOTOS: scene === "large" ? "300" : "60", PORT: String(port) } }));
// One that ends by itself never answers: its own words are above this.
let done = false;
for (const p of photos) p.on("exit", (code, signal) => { if (done) return; console.error(`A photo server ended before it was asked to (${signal ?? code})`); photos.forEach((x) => x.kill()); process.exit(1); });
for (const port of [PHOTOS, SCENE]) for (let i = 0; ; i++) {
  if ((await fetch(`http://127.0.0.1:${port}/__test/state`).catch(() => null))?.ok) break;
  if (i > 90) throw new Error("The photo server did not start");
  await new Promise((r) => setTimeout(r, 1000));
}
const gradle = spawn("./gradlew", [":engine:test", "--tests", "*.Live*Test", "--rerun", ":app:testDebugUnitTest", "--tests", "*.Live*Test", "--rerun", "--console=plain", ...process.argv.slice(2)], {
  cwd: here(".."), stdio: "inherit", env: { ...process.env, PIXELROLL_LIVE: `http://127.0.0.1:${server.address().port}`, PIXELROLL_LIBRARY: `http://127.0.0.1:${PHOTOS}`, PIXELROLL_SCENE: `http://127.0.0.1:${SCENE}` },
});
gradle.on("exit", (code) => { done = true; photos.forEach((p) => p.kill()); process.exit(code ?? 1); });

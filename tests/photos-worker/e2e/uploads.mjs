// Large uploads in Cloudflare's own runtime, from a real browser to a real S3
// server: the Workers' bundles in workerd, Chromium in front and MinIO behind.
// What Jest cannot show: streams through service bindings and Durable Objects,
// CORS, presigned addresses, and what happens when the browser is killed.
//
//   node tests/photos-worker/e2e/uploads.mjs [--size-mb 200] [--case direct|closed|killed|worker|dav|draft|tus|camera]
//
// Needs MinIO on S3_URL (docs/runbook.md) and Playwright's Chromium. Not part of
// `pnpm test`: a CI lane has neither.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openAsBlob, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dialects, interop } from "../interop/resumable.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const arg = (name, fallback) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback);
const SIZE = Number(arg("size-mb", "200")) * 1024 * 1024 + 12_345;
const ONLY = arg("case", null);
const S3_URL = process.env.S3_URL ?? "http://127.0.0.1:9000";
const DAV_URL = process.env.DAV_URL ?? "http://127.0.0.1:9910";
const KEYS = { accessKeyId: "conformance", secretAccessKey: "conformance-secret" };
const ORG = "org_588df0a755204f96a6bf0da326e9daa0";

const fromHub = createRequire(join(ROOT, "apps/storage-hub-worker/package.json"));
const fromWrangler = createRequire(fromHub.resolve("wrangler/package.json"));
const { Miniflare, convertV4MiniflareOptions } = fromWrangler("miniflare");
const esbuild = fromWrangler("esbuild");
const { chromium } = createRequire(import.meta.url)("playwright");
const out = mkdtempSync(join(tmpdir(), "uploads-e2e-"));

// ── the Workers, bundled as they are deployed ───────────────────────────────
const bundle = (app) => {
  const dir = join(out, app);
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--env", "stage", "--outdir", dir], { cwd: join(ROOT, "apps", app), stdio: "pipe" });
  return join(dir, "index.js");
};
const [photos, hub] = [bundle("photos-worker"), bundle("storage-hub-worker")];

/** Stands for api-edge, identity, membership and custody: who is asking, and the keys to the storage. */
const stub = `
const custody = ${JSON.stringify({ s3: { kind: "s3", provider: "s3-compatible", endpoint: S3_URL, bucket: "conformance", region: "us-east-1", ...KEYS }, webdav: { kind: "basic", provider: "webdav", url: DAV_URL, username: "conformance", password: "conformance-secret" } })};
const cors = (r, o) => { const h = new Headers(r.headers); h.set("access-control-allow-origin", o ?? "*"); h.set("access-control-allow-headers", "authorization, content-type, x-request-id, accept"); h.set("access-control-allow-methods", "GET, POST, PUT, DELETE"); return new Response(r.body, { status: r.status, headers: h }); };
export default { async fetch(req, env) {
  const u = new URL(req.url);
  if (u.pathname.includes("/authorization-context")) { const { orgId } = await req.json(); return Response.json({ data: { memberships: [{ kind: "role_assignment", role: "owner", scope: { kind: "organization", orgId } }] } }); }
  if (u.pathname.startsWith("/v1/internal/storage-credentials")) return Response.json({ data: { facts: {}, ...custody[/isc_(\\w+)/.exec(u.pathname)[1]] } });
  if (req.method === "OPTIONS") return cors(new Response(null, { status: 204 }), req.headers.get("origin"));
  const h = new Headers({ "x-actor-subject-id": "usr_owner", "x-actor-subject-type": "user" });
  for (const [n, v] of req.headers) if (/^(content-type|origin|range|repr-digest|upload-.*|x-pixelroll-.*)$/.test(n)) h.set(n, v);
  const res = await env.PHOTOS.fetch("https://photos.internal" + u.pathname + u.search, { method: req.method, headers: h, ...(["GET", "HEAD", "DELETE"].includes(req.method) ? {} : { body: req.body }) });
  return cors(res, req.headers.get("origin"));
} };`;

const D1 = ["DB_CONTROL", "DB_IDX_00", "DB_IDX_01", "DB_IDX_02", "DB_IDX_03"];
const worker = { modules: true, compatibilityDate: "2025-05-01", compatibilityFlags: ["nodejs_compat"] };
const databases = Object.fromEntries(D1.map((n) => [n, n]));
const options = {
  host: "127.0.0.1",
  port: 0,
  workers: [
    { ...worker, name: "edge", script: stub, serviceBindings: { PHOTOS: "photos" } },
    { ...worker, name: "photos", modules: [{ type: "ESModule", path: photos }], modulesRoot: dirname(photos), bindings: { ENVIRONMENT: "stage" }, d1Databases: databases, serviceBindings: { STORAGE_HUB_WORKER: "hub", MEMBERSHIP_WORKER: "edge" } },
    {
      ...worker, name: "hub", modules: [{ type: "ESModule", path: hub }], modulesRoot: dirname(hub), bindings: { ENVIRONMENT: "stage" }, d1Databases: databases,
      serviceBindings: { INTEGRATIONS_WORKER: "edge", MEMBERSHIP_WORKER: "edge" },
      durableObjects: Object.fromEntries([["POOL_LEDGER", "PoolLedger"], ["CONNECTION_GOVERNOR", "ConnectionGovernor"], ["FILE_INDEXER", "FileIndexer"], ["TRANSFER_QUEUE", "TransferQueue"], ["PLACEMENT_KEEPER", "PlacementKeeper"], ["UPLOAD_SESSION", "UploadSession"]].map(([b, className]) => [b, { className, useSQLite: true }])),
    },
  ],
};
// Miniflare 5 has another shape for its options, and this for the old one.
const mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);
const api = (await mf.ready).origin;
const manifest = readFileSync(join(ROOT, "packages/db/src/photos-manifest.ts"), "utf8");
for (const name of D1) {
  const db = await mf.getD1Database(name, "hub");
  const dir = name === "DB_CONTROL" ? "photos-control" : "photos-index";
  for (const [, path] of manifest.matchAll(new RegExp(`path: "(${dir}/[^"]+)"`, "g"))) {
    const sql = readFileSync(join(ROOT, "packages/db/src/migrations", path), "utf8").replace(/^--.*$/gm, "");
    for (const s of sql.split(/;\s*$/m)) if (s.trim()) await db.prepare(s).run();
  }
}
const call = async (path, init) => {
  const res = await fetch(`${api}/v1/organizations/${ORG}/photos${path}`, init);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res;
};
const libraryId = (await (await call("/tenants", { method: "POST" })).json()).data.libraries[0].id;
const control = await mf.getD1Database("DB_CONTROL", "hub");
const { id: tenantId } = await control.prepare("SELECT id FROM photos_tenant").first();
/** The one connection there is, or another beside it: a bucket or a folder of its own. */
const connect = async (kind, beside = false) => {
  if (!beside) await control.prepare("UPDATE storage_connection SET state = 'removed'").run();
  const id = `con_${"0123456789ABCDEFGHJKMNPQRS".split("").map(() => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[Math.floor(Math.random() * 32)]).join("")}`;
  await control.prepare("INSERT INTO storage_connection (id, tenant_id, provider, integration_ref, label, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)").bind(id, tenantId, kind === "s3" ? "s3-compatible" : "webdav", `isc_${kind}`, id, `e2e-${id}`).run();
  return id;
};

// ── the page ────────────────────────────────────────────────────────────────
const { outputFiles } = await esbuild.build({
  stdin: {
    resolveDir: join(ROOT, "tests/photos-worker/e2e"),
    contents: `
      import { PixelRoll } from "../../../packages/sdk/src/index.ts";
      import { fileSource, uploadFile } from "../../../packages/upload-client/src/index.ts";
      window.go = async (api, orgId, libraryId, over) => {
        const sdk = new PixelRoll({ baseUrl: api });
        const began = performance.now();
        const said = { first: null, via: new Set(), phases: {} };
        const { asset, duplicate } = await uploadFile(sdk.photoUploads, fileSource(document.querySelector('input').files[0]), { orgId, libraryId, ...over, onProgress: (p) => {
          window.progress = p;
          if (p.phase === "sending" && said.first === null) said.first = p.bytes;
          if (p.via) said.via.add(p.via);
          said.phases[p.phase] ??= Math.round(performance.now() - began);
        } });
        return { asset, duplicate, first: said.first, via: [...said.via], phases: said.phases, ms: Math.round(performance.now() - began) };
      };`,
  },
  bundle: true, write: false, format: "esm", platform: "browser", target: "es2022", logLevel: "error",
  plugins: [{ name: "workspace", setup: (b) => b.onResolve({ filter: /^@saas\// }, ({ path }) => { const [name, sub] = path.slice(6).split("/"); return { path: join(ROOT, "packages", name, "src", `${sub ?? "index"}.ts`) }; }) }],
});
const page = createServer((req, res) => {
  res.setHeader("content-type", req.url === "/app.js" ? "text/javascript" : "text/html");
  res.end(req.url === "/app.js" ? outputFiles[0].text : '<!doctype html><title>e2e</title><input type="file"><script type="module" src="/app.js"></script>');
});
await new Promise((r) => page.listen(0, "127.0.0.1", r));
const app = `http://127.0.0.1:${page.address().port}`;

const open = async (setUp) => {
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await setUp?.(tab);
  await tab.goto(app);
  await tab.waitForFunction(() => typeof window.go === "function");
  return { browser, tab };
};
/** Megabytes that differ, the same for the same seed; made, never committed. */
const files = new Map();
const fileOf = (seed) => {
  if (files.has(seed)) return files.get(seed);
  const path = join(out, `clip-${seed}.mov`);
  const block = Buffer.alloc(8 * 1024 * 1024);
  for (let i = 0, x = (seed * 2654435761) >>> 0 || 1; i < block.length; i++) {
    x = (x ^ (x << 13)) >>> 0;
    x ^= x >>> 17;
    x = (x ^ (x << 5)) >>> 0;
    block[i] = x;
  }
  const hash = createHash("sha256");
  const fd = openSync(path, "w");
  for (let at = 0, n = 0; at < SIZE; at += block.length, n++) {
    block.writeUInt32LE(n, 0);
    const piece = block.subarray(0, Math.min(block.length, SIZE - at));
    hash.update(piece);
    writeSync(fd, piece);
  }
  closeSync(fd);
  files.set(seed, { path, sha256: hash.digest("hex") });
  return files.get(seed);
};
const run = async (tab, seed, over = {}) => {
  await tab.setInputFiles("input", fileOf(seed).path);
  return tab.evaluate(([...a]) => window.go(...a), [api, ORG, libraryId, over]);
};
/** What is on the storage now, read back through the API. */
const proveSame = async (asset, seed) => {
  const h = createHash("sha256");
  for await (const b of (await call(`/assets/${asset.id}/original`)).body) h.update(b);
  must(h.digest("hex") === fileOf(seed).sha256, "the stored file is not the browser's file");
  rmSync(fileOf(seed).path);
};
const must = (ok, why) => {
  if (!ok) throw new Error(why);
};

const CASES = {
  async direct() {
    await connect("s3");
    let through = 0;
    const { browser, tab } = await open((t) => t.on("request", (r) => r.url().includes("/content") && through++));
    const r = await run(tab, 1);
    must(r.via.join() === "direct" && through === 0 && !r.duplicate, `went ${r.via}, ${through} requests with bytes through PixelRoll`);
    await proveSame(r.asset, 1);
    await browser.close();
    return r;
  },
  async closed() {
    await connect("s3");
    // A bucket whose CORS rules leave this page out.
    const { browser, tab } = await open((t) => t.route(`${S3_URL}/**`, (x) => x.abort("failed")));
    const r = await run(tab, 2);
    must(r.via.join() === "direct,pixelroll", `went ${r.via}`);
    await proveSame(r.asset, 2);
    await browser.close();
    return r;
  },
  async killed() {
    const all = {};
    for (const [seed, via] of [[3, "auto"], [4, "pixelroll"]]) {
      await connect("s3");
      const first = await open();
      const going = run(first.tab, seed, { via }).catch(() => null);
      await first.tab.waitForFunction((n) => window.progress?.phase === "sending" && window.progress.bytes > n, SIZE * 0.4, { polling: 20, timeout: 600_000 });
      await first.browser.close();
      await going;
      const second = await open();
      const r = await run(second.tab, seed, { via });
      must(r.first > SIZE * 0.3, `began again at ${r.first} of ${SIZE}`);
      await proveSame(r.asset, seed);
      await second.browser.close();
      all[via] = r;
    }
    return all;
  },
  async worker() {
    await connect("s3");
    const { browser, tab } = await open();
    const r = await run(tab, 5, { via: "pixelroll" });
    await proveSame(r.asset, 5);
    await browser.close();
    return r;
  },
  async dav() {
    await connect("webdav");
    const { browser, tab } = await open();
    const r = await run(tab, 6);
    must(r.via.join() === "pixelroll", `went ${r.via}`);
    await proveSame(r.asset, 6);
    await browser.close();
    return r;
  },
  /** The resumable-upload draft, from a client that shares no code with us; the file goes to a bucket and to a folder. */
  async draft() {
    const all = {};
    for (const kind of ["s3", "webdav"]) {
      await connect(kind);
      const { id, sha256 } = await interop(dialects.native({ api, org: ORG, library: libraryId }), SIZE);
      const h = createHash("sha256");
      for await (const b of (await call(`/assets/${id}/original`)).body) h.update(b);
      must(h.digest("hex") === sha256, "the stored file is not the client's file");
      all[kind] = id;
    }
    return all;
  },
  /** A phone's cloud put a video on WebDAV; it becomes a photo in the bucket, once, with nobody sending anything. */
  async camera() {
    await connect("s3");
    const cloud = await connect("webdav", true);
    await control.prepare("UPDATE storage_connection SET mode = 'ro' WHERE id = ?").bind(cloud).run();
    const auth = { authorization: `Basic ${Buffer.from("conformance:conformance-secret").toString("base64")}` };
    for (const dir of [`e2e-${cloud}`, `e2e-${cloud}/Camera Roll`]) await fetch(`${DAV_URL}/${encodeURI(dir)}`, { method: "MKCOL", headers: auth });
    const name = "Camera Roll/VID_1.mp4";
    const put = await fetch(`${DAV_URL}/${encodeURI(`e2e-${cloud}/${name}`)}`, { method: "PUT", headers: auth, body: await openAsBlob(fileOf(8).path) });
    must(put.ok, `the server took no file: ${put.status}`);
    const index = await mf.getD1Database("DB_IDX_00", "hub");
    await index.prepare("INSERT INTO storage_file (tenant_id, connection_id, ref, name, size_bytes, checksum, checksum_kind, modified_at, scan) VALUES (?, ?, ?, ?, ?, NULL, 'etag', ?, 1)").bind(tenantId, cloud, `e2e-${cloud}/${name}`, name, SIZE, Date.now() - 3_600_000).run();
    await call("/camera-folders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ connectionId: cloud, folder: "Camera Roll", libraryId }) });
    const cron = (await mf.getWorker("photos")).scheduled;
    let row = null;
    for (let i = 0; i < 240 && !["done", "failed"].includes(row?.state); i++) {
      // The clock of the test: what waits for minutes is due now.
      await control.batch([control.prepare("UPDATE photos_camera_folder SET checked_at = 0"), control.prepare("UPDATE photos_upload SET updated_at = 0 WHERE state = 'checking'")]);
      await cron({ cron: "2-59/5 * * * *" });
      await cron({ cron: "*/5 * * * *" });
      await new Promise((r) => setTimeout(r, 1000));
      row = await control.prepare("SELECT state, error, result_id FROM photos_upload WHERE library_id = ? ORDER BY created_at DESC LIMIT 1").bind(libraryId).first();
    }
    must(row?.state === "done", JSON.stringify(row));
    const { n } = await control.prepare("SELECT count(*) AS n FROM photos_upload WHERE state <> 'cancelled' AND connection_id IN (SELECT id FROM storage_connection WHERE state <> 'removed')").first();
    must(n === 1, `fetched ${n} times`);
    await proveSame({ id: row.result_id }, 8);
    return { asset: { id: row.result_id } };
  },
  /** tus-js-client, another project's uploader, which speaks an earlier version of the draft (interop version 6). */
  async tus() {
    const { Upload } = await import("tus-js-client");
    await connect("s3");
    const { path } = fileOf(7);
    // Not a stream of the file: from one, 4.3.1 never says which part is the last.
    const bytes = readFileSync(path);
    const sha1 = createHash("sha1").update(bytes).digest("base64");
    let url = null;
    const go = (stopAt) =>
      new Promise((done, fail) => {
        let body = "";
        const u = new Upload(bytes, {
          endpoint: `${api}/v1/organizations/${ORG}/photos/libraries/${libraryId}/assets`, uploadUrl: url, protocol: "ietf-draft-05", uploadSize: SIZE, chunkSize: 20_000_000, retryDelays: null,
          headers: { "upload-length": String(SIZE), "x-pixelroll-filename": "tus.mov", "repr-digest": `sha=:${sha1}:` },
          onUploadUrlAvailable: () => (url = u.url),
          onAfterResponse: (_req, res) => void (body = res.getBody() || body),
          onChunkComplete: (_n, at) => stopAt && at >= stopAt && u.abort().then(() => done(at), fail),
          onError: fail,
          onSuccess: () => done(JSON.parse(body).data),
        });
        u.start();
      });
    const stopped = await go(SIZE / 3);
    const { asset, duplicate } = await go(null);
    must(stopped < SIZE && !duplicate, "it was to be stopped and to go on");
    await proveSame(asset, 7);
    return { asset, stopped };
  },
};

let failed = 0;
for (const [name, work] of Object.entries(CASES)) {
  if (ONLY && ONLY !== name) continue;
  const began = Date.now();
  try {
    const r = await work();
    console.log(`ok   ${name}  ${((Date.now() - began) / 1000).toFixed(1)}s  ${JSON.stringify(r, (k, v) => (k === "asset" ? v.id : v))}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}  ${err.stack ?? err}`);
  }
}
const left = await control.prepare("SELECT state, count(*) AS n FROM photos_upload GROUP BY state").all();
console.log("uploads", JSON.stringify(left.results));
page.close();
await mf.dispose();
rmSync(out, { recursive: true, force: true });
process.exit(failed ? 1 : 0);

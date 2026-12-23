// The Workers a home agent talks to, in Cloudflare's own runtime (workerd):
// api-edge, storage-hub-worker and photos-worker as they are deployed, with
// identity, membership and custody stood in for. For agent.mjs.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** A folder that is gone with this process. */
const scratch = (name) => {
  const dir = mkdtempSync(join(tmpdir(), name));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
export const OTHER_ORG = "org_688df0a755204f96a6bf0da326e9daa0";
const exec = promisify(execFile);

const stub = `
export default { async fetch(req) {
  const u = new URL(req.url);
  const token = (req.headers.get("authorization") ?? "").replace("Bearer ", "");
  if (u.pathname.includes("/auth/resolve")) return token.startsWith("usr_") ? Response.json({ data: { actor: { actorType: "user", actorId: token, email: token + "@example.com" }, session: { id: "ses_1" }, user: { id: token, email: token + "@example.com", displayName: token } } }) : Response.json({ error: { code: "unauthenticated", message: "no" } }, { status: 401 });
  if (u.pathname.includes("/authorization-context")) {
    const { orgId, subject } = await req.json();
    // usr_other has the other workspace, usr_viewer may only look, usr_owner has the first.
    const mine = orgId.startsWith("688df0a7") ? subject.id === "usr_other" : subject.id !== "usr_other";
    return Response.json({ data: { memberships: mine ? [{ kind: "role_assignment", role: subject.id === "usr_viewer" ? "viewer" : "owner", scope: { kind: "organization", orgId } }] : [] } });
  }
  // Nothing in these tests has a key, so there is none to keep.
  if (u.pathname.startsWith("/v1/internal/ai-credentials")) return Response.json({ data: { ref: "iag_1", provider: "immich-ml-home", secrets: {} } });
  return Response.json({ error: { code: "not_found", message: u.pathname } }, { status: 404 });
} };`;

const D1 = ["DB_CONTROL", "DB_IDX_00", "DB_IDX_01", "DB_IDX_02", "DB_IDX_03"];
const HUB_OBJECTS = [["POOL_LEDGER", "PoolLedger"], ["CONNECTION_GOVERNOR", "ConnectionGovernor"], ["FILE_INDEXER", "FileIndexer"], ["TRANSFER_QUEUE", "TransferQueue"], ["UPLOAD_SESSION", "UploadSession"], ["AGENT_SESSION", "AgentSession"]];

const fromHub = createRequire(join(ROOT, "apps/storage-hub-worker/package.json"));
const fromWrangler = createRequire(fromHub.resolve("wrangler/package.json"));

/** Runs some of the repository's TypeScript in this process. */
export async function load(contents) {
  const file = join(scratch("agent-tools-"), "tools.mjs");
  await fromWrangler("esbuild").build({
    stdin: { contents, resolveDir: ROOT, loader: "ts" }, bundle: true, format: "esm", platform: "node", outfile: file, logLevel: "error",
    plugins: [{ name: "workspace", setup: (b) => b.onResolve({ filter: /^@saas\// }, ({ path }) => { const [name, sub] = path.slice(6).split("/"); return { path: join(ROOT, "packages", name, "src", `${sub ?? "index"}.ts`) }; }) }],
  });
  return import(file);
}

export async function world({ photosVars = {} } = {}) {
  const { Miniflare, convertV4MiniflareOptions } = fromWrangler("miniflare");
  const out = scratch("agent-e2e-");
  const bundle = async (app) => {
    const dir = join(out, app);
    await exec("npx", ["wrangler", "deploy", "--dry-run", "--env", "stage", "--outdir", dir], { cwd: join(ROOT, "apps", app) });
    return join(dir, "index.js");
  };
  const [edge, hub, photos] = await Promise.all(["api-edge", "storage-hub-worker", "photos-worker"].map(bundle));
  const databases = Object.fromEntries(D1.map((n) => [n, n]));
  const as = (name, path) => ({ name, modules: [{ type: "ESModule", path }], modulesRoot: dirname(path), compatibilityDate: "2025-05-01", compatibilityFlags: ["nodejs_compat"] });
  const objects = (list) => Object.fromEntries(list.map(([b, className]) => [b, { className, useSQLite: true }]));
  const options = {
    host: "127.0.0.1", port: 0,
    workers: [
      { ...as("edge", edge), bindings: { ENVIRONMENT: "stage" }, durableObjects: objects([["RATE_LIMITER_DO", "RateLimiterDO"]]), serviceBindings: { IDENTITY_WORKER: "stub", MEMBERSHIP_WORKER: "stub", STORAGE_HUB_WORKER: "hub", PHOTOS_WORKER: "photos" } },
      { ...as("hub", hub), bindings: { ENVIRONMENT: "stage" }, d1Databases: databases, durableObjects: objects(HUB_OBJECTS), serviceBindings: { MEMBERSHIP_WORKER: "stub", INTEGRATIONS_WORKER: "stub" } },
      { ...as("photos", photos), bindings: { ENVIRONMENT: "stage", ...photosVars }, d1Databases: databases, durableObjects: objects([["AI_RUNNER", "AiRunner"], ["PEOPLE_INDEX", "PeopleIndex"]]), images: { binding: "IMAGES" }, workflows: { ASSET_PIPELINE: { name: "asset-pipeline", className: "AssetPipeline" } }, serviceBindings: { STORAGE_HUB_WORKER: "hub", MEMBERSHIP_WORKER: "stub", INTEGRATIONS_WORKER: "stub" } },
      { name: "stub", modules: true, script: stub, compatibilityDate: "2025-05-01" },
    ],
  };
  const mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);
  const api = (await mf.ready).origin;
  const manifest = readFileSync(join(ROOT, "packages/db/src/photos-manifest.ts"), "utf8");
  await Promise.all(D1.map(async (name) => {
    const db = await mf.getD1Database(name, "hub");
    const dir = name === "DB_CONTROL" ? "photos-control" : "photos-index";
    for (const [, path] of manifest.matchAll(new RegExp(`path: "(${dir}/[^"]+)"`, "g"))) {
      const sql = readFileSync(join(ROOT, "packages/db/src/migrations", path), "utf8").replace(/^--.*$/gm, "");
      // A trigger has semicolons inside.
      for (const s of sql.split(/;\s*$/m).reduce((all, part) => { const last = all.at(-1); if (last && /CREATE TRIGGER/i.test(last) && !/\bEND\s*$/i.test(last)) all[all.length - 1] = `${last};${part}`; else all.push(part); return all; }, [])) if (s.trim()) await db.prepare(s).run();
    }
  }));
  /** A person's request; `who` is their id. Answers `[status, body]`. */
  // Each on a connection of its own: workerd closes one whose request it refused before
  // reading the body, and the next request could still go out on it.
  const call = async (method, path, body, { who = "usr_owner", org = ORG } = {}) => {
    const res = await fetch(`${api}/v1/organizations/${org}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return [res.status, await res.json().catch(() => null)];
  };
  const control = await mf.getD1Database("DB_CONTROL", "hub");
  return { mf, api, call, control, close: () => mf.dispose() };
}

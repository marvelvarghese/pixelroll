import { controlScope, contextForTenant, indexScope, newId, type IndexScope, type TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { originalKey } from "./original-key.js";
import { headObject, putObject, readFirst, StorageCallError } from "./storage-client.js";

// Scrub and repair (design §1.2 replica.state; placement design): a pass over
// a tenant's original copies compares what each provider reports now (Drive
// md5Checksum, S3/R2 ETag, size) with what the index recorded at write. A
// sample pass also re-reads the bytes and recomputes SHA-256. A copy that is
// missing or changed is repaired from a healthy copy when one exists. Each
// asset's replica_state is recomputed from its verified copies.

export type ScrubKind = "full" | "sample";

export interface ScrubSummary {
  kind: ScrubKind;
  checked: number;
  ok: number;
  missing: number;
  mismatch: number;
  errors: number;
  repaired: number;
}

interface ReplicaRow {
  id: string;
  asset_id: string;
  connection_id: string;
  path: string;
  provider_checksum: string | null;
  sha256: string | null;
  size_bytes: number;
  state: string;
}

const BATCH = 200;
export const SAMPLE_RATE = 0.005;

async function sha256Hex(b: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", b);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** One replica checked: ok, missing, mismatch, or error (the provider did not answer). */
export async function checkReplica(env: Env, ctx: TenantContext, r: ReplicaRow, deep: boolean, requestId: string): Promise<"ok" | "missing" | "mismatch" | "error"> {
  const hub = env.STORAGE_HUB_WORKER!;
  try {
    const head = await headObject(hub, ctx.tenantId, r.connection_id, r.path, requestId, "background");
    if (!head) return "missing";
    if (r.provider_checksum && head.providerChecksum && head.providerChecksum !== r.provider_checksum) return "mismatch";
    if (head.sizeBytes && r.size_bytes && head.sizeBytes !== r.size_bytes) return "mismatch";
    if (deep && r.sha256) {
      const res = await readFirst(hub, ctx.tenantId, [{ connectionId: r.connection_id, path: r.path }], requestId, "background");
      if ((await sha256Hex(await res.arrayBuffer())) !== r.sha256) return "mismatch";
    }
    return "ok";
  } catch (err) {
    if (err instanceof StorageCallError && err.status === 404) return "missing";
    return "error";
  }
}

/** Rewrites a bad copy from a healthy one; returns the new path, or null. */
export async function repairReplica(env: Env, ctx: TenantContext, bad: ReplicaRow, healthy: ReplicaRow[], key: string, requestId: string) {
  if (healthy.length === 0) return null;
  const hub = env.STORAGE_HUB_WORKER!;
  const res = await readFirst(hub, ctx.tenantId, healthy.map((h) => ({ connectionId: h.connection_id, path: h.path })), requestId, "repair");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bad.sha256 && (await sha256Hex(bytes.buffer as ArrayBuffer)) !== bad.sha256) return null;
  return putObject(hub, ctx.tenantId, bad.connection_id, key, bytes, res.headers.get("content-type") ?? "application/octet-stream", requestId, "repair", bad.path);
}

function replicaStateOf(ok: number, wanted: number): "ok" | "under" | "last_copy" | "lost" {
  if (ok <= 0) return "lost";
  if (ok >= wanted) return "ok";
  return ok === 1 ? "last_copy" : "under";
}

/**
 * Scrubs one tenant: every original copy (full), or a random SAMPLE_RATE of
 * them read in full (sample). Returns the summary it also records.
 */
export async function scrubTenant(env: Env, tenantId: string, kind: ScrubKind, now = Date.now(), random = Math.random): Promise<ScrubSummary> {
  const ctx = await contextForTenant(env, tenantId, "cron:scrub");
  if (!ctx) throw new Error(`no tenant ${tenantId}`);
  const s = indexScope(env, ctx);
  const sum: ScrubSummary = { kind, checked: 0, ok: 0, missing: 0, mismatch: 0, errors: 0, repaired: 0 };
  const requestId = `scrub_${tenantId}_${now}`;
  let after = "";
  for (;;) {
    const page = await s.select<ReplicaRow>(
      "photos_replica",
      { asset_id: { not: null }, state: { in: ["ok", "suspect", "missing"] }, id: { gt: after } },
      { orderBy: [["id", "asc"]], limit: BATCH },
    );
    if (page.length === 0) break;
    after = page[page.length - 1]!.id;
    const byAsset = new Map<string, ReplicaRow[]>();
    for (const r of page) byAsset.set(r.asset_id, [...(byAsset.get(r.asset_id) ?? []), r]);
    for (const [assetId, reps] of byAsset) {
      // An asset's copies can straddle a page boundary; read them all.
      const all = await s.select<ReplicaRow>("photos_replica", { asset_id: assetId, state: { in: ["ok", "suspect", "missing"] } });
      const todo = kind === "full" ? reps : reps.filter(() => random() < SAMPLE_RATE);
      if (todo.length === 0) continue;
      const results = new Map<string, "ok" | "missing" | "mismatch" | "error">();
      for (const r of todo) {
        const st = await checkReplica(env, ctx, r, kind === "sample", requestId);
        results.set(r.id, st);
        sum.checked++;
        sum[st === "error" ? "errors" : st]++;
      }
      await settle(env, s, ctx, assetId, all, results, sum, now, requestId);
    }
  }
  await recordRun(env, ctx, sum, now);
  return sum;
}

async function settle(
  env: Env,
  s: IndexScope,
  ctx: TenantContext,
  assetId: string,
  all: ReplicaRow[],
  results: Map<string, "ok" | "missing" | "mismatch" | "error">,
  sum: ScrubSummary,
  now: number,
  requestId: string,
) {
  const stmts: D1PreparedStatement[] = [];
  const healthy = all.filter((r) => (results.get(r.id) ?? (r.state === "ok" ? "ok" : "bad")) === "ok");
  let okCount = healthy.length;
  // A path is the provider's name for the file (an id, in Drive), not a key to write it under.
  const asset = all.length > healthy.length ? await s.first<{ taken_at: number; mime: string }>("photos_asset", { id: assetId }) : null;
  const key = asset ? originalKey(assetId, asset.taken_at, asset.mime) : assetId;
  for (const r of all) {
    const st = results.get(r.id);
    if (!st || st === "error") continue;
    if (st === "ok") {
      stmts.push(s.updateStatement("photos_replica", { id: r.id }, { state: "ok", verified_at: now }));
      continue;
    }
    const fixed = await repairReplica(env, ctx, r, healthy, key, requestId).catch(() => null);
    if (fixed) {
      sum.repaired++;
      okCount++;
      stmts.push(s.updateStatement("photos_replica", { id: r.id }, { state: "ok", path: fixed.path, provider_checksum: fixed.providerChecksum, verified_at: now }));
      stmts.push(s.insertStatement("photos_change", { id: newId("chg", now), entity: "replica", entity_id: r.id, op: "upsert", at: now }));
    } else {
      stmts.push(s.updateStatement("photos_replica", { id: r.id }, { state: st === "missing" ? "missing" : "suspect" }));
    }
  }
  stmts.push(s.updateStatement("photos_asset", { id: assetId }, { replica_state: replicaStateOf(okCount, all.length), updated_at: now }));
  await s.atomically(stmts);
}

async function recordRun(env: Env, ctx: TenantContext, sum: ScrubSummary, now: number) {
  await controlScope(env, ctx).insert("storage_scrub_run", {
    id: newId("scr", now),
    kind: sum.kind,
    started_at: now,
    finished_at: Date.now(),
    checked: sum.checked,
    ok: sum.ok,
    missing: sum.missing,
    mismatch: sum.mismatch,
    errors: sum.errors,
    repaired: sum.repaired,
  });
}

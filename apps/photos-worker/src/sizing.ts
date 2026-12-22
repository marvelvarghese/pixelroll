import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { percentile } from "./thumbs.js";

// PX-7 spike: how big is an asset row in a D1 index shard, how fast are the
// timeline's bucket queries at 200k assets, and how fast is a tenant-filtered
// Vectorize query at 200k vectors. The table is a spike copy of design §1.2's
// `asset` (the real one lands with PX-9's migrations) and is dropped after PX1.

const DDL = [
  `CREATE TABLE IF NOT EXISTS spike_asset (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, library_id TEXT NOT NULL, owner_id TEXT NOT NULL,
    checksum_sha1 TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, size_bytes INTEGER NOT NULL,
    taken_at INTEGER NOT NULL, tz TEXT, width INTEGER, height INTEGER, duration_ms INTEGER, exif TEXT,
    geo_lat REAL, geo_lon REAL, favourite INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
    trashed_at INTEGER, visibility TEXT NOT NULL DEFAULT 'timeline', replica_state TEXT NOT NULL DEFAULT 'ok',
    pipeline_state TEXT NOT NULL DEFAULT 'done', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS spike_asset_checksum ON spike_asset (library_id, checksum_sha1)`,
  `CREATE INDEX IF NOT EXISTS spike_asset_timeline ON spike_asset (tenant_id, library_id, trashed_at, taken_at DESC)`,
];

const COLS =
  "id, tenant_id, library_id, owner_id, checksum_sha1, kind, mime, size_bytes, taken_at, tz, width, height, duration_ms, exif, geo_lat, geo_lon, favourite, created_at, updated_at";
const PER_ROW = 19;
// D1 binds at most 100 parameters per statement: 5 rows of 19 per INSERT.
const ROWS_PER_STMT = 5;

const CAMERAS = ["Pixel 9", "iPhone 16 Pro", "Galaxy S25", "X100VI", "EOS R6"];
const SPAN_MS = 12 * 365 * 24 * 3600 * 1000; // twelve years of photos
const EPOCH = Date.UTC(2014, 0, 1);

/** A deterministic pseudo-random stream, so a reload writes the same rows. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export function syntheticRow(tenant: string, n: number): unknown[] {
  const r = rng(n * 2654435761);
  const video = r() < 0.08;
  const taken = EPOCH + Math.floor(r() * SPAN_MS);
  const exif = JSON.stringify({
    make: "Synthetic",
    model: CAMERAS[n % CAMERAS.length],
    fNumber: 1.8 + Math.floor(r() * 10) / 10,
    exposureTime: `1/${60 + Math.floor(r() * 2000)}`,
    iso: 50 * (1 + Math.floor(r() * 64)),
    focalLength: 24 + Math.floor(r() * 50),
    lensModel: "Synthetic 24-70",
    orientation: 1,
  });
  const sha1 = [...Array(40)].map(() => Math.floor(r() * 16).toString(16)).join("");
  return [
    `ast_${tenant}_${n.toString(36).padStart(8, "0")}`,
    tenant,
    `lib_${tenant}_default`,
    `usr_${tenant}_owner`,
    sha1,
    video ? "video" : "image",
    video ? "video/mp4" : "image/jpeg",
    video ? 20_000_000 + Math.floor(r() * 200_000_000) : 1_500_000 + Math.floor(r() * 6_000_000),
    taken,
    "Asia/Kolkata",
    4032,
    3024,
    video ? 5000 + Math.floor(r() * 120_000) : null,
    exif,
    r() < 0.6 ? 8 + r() * 25 : null,
    r() < 0.6 ? 68 + r() * 29 : null,
    r() < 0.03 ? 1 : 0,
    taken + 60_000,
    taken + 60_000,
  ];
}

function db(env: Env): D1Database {
  if (!env.DB_IDX_00) throw new Error("DB_IDX_00 is not bound");
  return env.DB_IDX_00;
}

const TENANT_RE = /^[a-z0-9]{1,24}$/;

/** POST …/photos/spike/sizing:load {tenant, from, count}: inserts rows from..from+count. */
export async function handleLoad(env: Env, body: unknown, requestId: string): Promise<Response> {
  const b = (body ?? {}) as { tenant?: unknown; from?: unknown; count?: unknown };
  const tenant = String(b.tenant ?? "");
  const from = Number(b.from ?? 0);
  const count = Math.min(Number(b.count ?? 5000), 10_000);
  if (!TENANT_RE.test(tenant) || !Number.isInteger(from) || from < 0 || !Number.isInteger(count) || count < 1) {
    return errorResponse("bad_request", "tenant [a-z0-9]{1,24}, integer from >= 0, count 1..10000", 400, requestId);
  }
  const d = db(env);
  const started = Date.now();
  await d.batch(DDL.map((sql) => d.prepare(sql)));
  const placeholders = `(${Array(PER_ROW).fill("?").join(",")})`;
  const stmts: D1PreparedStatement[] = [];
  for (let i = from; i < from + count; i += ROWS_PER_STMT) {
    const rows = Math.min(ROWS_PER_STMT, from + count - i);
    const values = Array.from({ length: rows }, (_, k) => syntheticRow(tenant, i + k)).flat();
    stmts.push(d.prepare(`INSERT OR IGNORE INTO spike_asset (${COLS}) VALUES ${Array(rows).fill(placeholders).join(",")}`).bind(...values));
  }
  let written = 0;
  let sizeAfter = 0;
  for (let i = 0; i < stmts.length; i += 200) {
    const results = await d.batch(stmts.slice(i, i + 200));
    for (const r of results) {
      written += r.meta.changes ?? 0;
      sizeAfter = r.meta.size_after ?? sizeAfter;
    }
  }
  return successResponse({ tenant, from, count, written, sizeAfterBytes: sizeAfter, ms: Date.now() - started }, requestId);
}

async function timed<T>(fn: () => Promise<D1Result<T>>): Promise<{ result: D1Result<T>; wallMs: number; sqlMs: number }> {
  const started = Date.now();
  const result = await fn();
  return { result, wallMs: Date.now() - started, sqlMs: result.meta.duration };
}

function summary(values: number[]) {
  return { n: values.length, p50: percentile(values, 50), p95: percentile(values, 95) };
}

/** GET …/photos/spike/sizing:stats?tenant=&runs=: size, bytes per asset, bucket timings. */
export async function handleStats(env: Env, tenant: string, runs: number, requestId: string): Promise<Response> {
  if (!TENANT_RE.test(tenant)) return errorResponse("bad_request", "Invalid tenant", 400, requestId);
  const d = db(env);
  const n = Math.min(Math.max(runs, 1), 50);
  const count = await d.prepare("SELECT count(*) AS c FROM spike_asset").first<{ c: number }>();
  const tenantCount = await d.prepare("SELECT count(*) AS c FROM spike_asset WHERE tenant_id = ?").bind(tenant).first<{ c: number }>();
  const pages = await d.prepare("PRAGMA page_count").first<{ page_count: number }>();
  const pageSize = await d.prepare("PRAGMA page_size").first<{ page_size: number }>();
  const dbBytes = (pages?.page_count ?? 0) * (pageSize?.page_size ?? 0);
  const lib = `lib_${tenant}_default`;

  const bucketsSql =
    "SELECT strftime('%Y-%m', taken_at / 1000, 'unixepoch') AS bucket, count(*) AS n FROM spike_asset " +
    "WHERE tenant_id = ? AND library_id = ? AND trashed_at IS NULL GROUP BY bucket ORDER BY bucket DESC";
  const bucketSql =
    "SELECT id, taken_at, width, height, kind, favourite FROM spike_asset " +
    "WHERE tenant_id = ? AND library_id = ? AND trashed_at IS NULL AND taken_at >= ? AND taken_at < ? ORDER BY taken_at DESC";

  const buckets: { wallMs: number; sqlMs: number }[] = [];
  const bucket: { wallMs: number; sqlMs: number; rows: number }[] = [];
  let bucketCount = 0;
  for (let i = 0; i < n; i++) {
    const b = await timed(() => d.prepare(bucketsSql).bind(tenant, lib).all());
    bucketCount = b.result.results.length;
    buckets.push({ wallMs: b.wallMs, sqlMs: b.sqlMs });
    // One month, chosen across the span so the cache does not answer them all.
    const m = new Date(EPOCH + ((i * 7919) % 144) * 30 * 24 * 3600 * 1000);
    const start = Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1);
    const end = Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1);
    const one = await timed(() => d.prepare(bucketSql).bind(tenant, lib, start, end).all());
    bucket.push({ wallMs: one.wallMs, sqlMs: one.sqlMs, rows: one.result.results.length });
  }
  const plan = await d.prepare(`EXPLAIN QUERY PLAN ${bucketSql}`).bind(tenant, lib, 0, 1).all();
  return successResponse(
    {
      rows: count?.c ?? 0,
      tenantRows: tenantCount?.c ?? 0,
      dbBytes,
      bytesPerAsset: count?.c ? Math.round(dbBytes / count.c) : null,
      timelineBuckets: { buckets: bucketCount, wallMs: summary(buckets.map((x) => x.wallMs)), sqlMs: summary(buckets.map((x) => x.sqlMs)) },
      oneBucket: { rowsP50: percentile(bucket.map((x) => x.rows), 50), wallMs: summary(bucket.map((x) => x.wallMs)), sqlMs: summary(bucket.map((x) => x.sqlMs)) },
      bucketPlan: plan.results,
    },
    requestId,
  );
}

function vector(seed: number): number[] {
  const r = rng(seed);
  const v = Array.from({ length: 512 }, () => r() * 2 - 1);
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

/** Tenant of vector n: three in four belong to the big tenant, the rest to 50 small ones. */
export function vectorTenant(big: string, n: number): string {
  return n % 4 === 3 ? `t${Math.floor(n / 4) % 50}` : big;
}

/** POST …/photos/spike/sizing:vectors {tenant, from, count}: upserts vectors from..from+count. */
export async function handleVectors(env: Env, body: unknown, requestId: string): Promise<Response> {
  if (!env.VEC_SPIKE) return errorResponse("internal_error", "VEC_SPIKE is not bound", 503, requestId);
  const b = (body ?? {}) as { tenant?: unknown; from?: unknown; count?: unknown };
  const tenant = String(b.tenant ?? "");
  const from = Number(b.from ?? 0);
  const count = Math.min(Number(b.count ?? 5000), 10_000);
  if (!TENANT_RE.test(tenant) || !Number.isInteger(from) || from < 0 || !Number.isInteger(count) || count < 1) {
    return errorResponse("bad_request", "tenant [a-z0-9]{1,24}, integer from >= 0, count 1..10000", 400, requestId);
  }
  const started = Date.now();
  let mutations = 0;
  for (let i = from; i < from + count; i += 1000) {
    const batch: VectorizeVector[] = [];
    for (let n = i; n < Math.min(i + 1000, from + count); n++) {
      const t = vectorTenant(tenant, n);
      batch.push({ id: `ast_${t}_${n.toString(36)}:clip-b32`, values: vector(n + 1), metadata: { tenant_id: t, library_id: `lib_${t}_default`, kind: "image" } });
    }
    await env.VEC_SPIKE.upsert(batch);
    mutations++;
  }
  return successResponse({ tenant, from, count, mutations, ms: Date.now() - started }, requestId);
}

/** GET …/photos/spike/sizing:vquery?tenant=&runs=: tenant-filtered top-20 timings. */
export async function handleVectorQuery(env: Env, tenant: string, runs: number, requestId: string): Promise<Response> {
  if (!env.VEC_SPIKE) return errorResponse("internal_error", "VEC_SPIKE is not bound", 503, requestId);
  if (!TENANT_RE.test(tenant)) return errorResponse("bad_request", "Invalid tenant", 400, requestId);
  const n = Math.min(Math.max(runs, 1), 50);
  const filtered: number[] = [];
  const small: number[] = [];
  let leaked = 0;
  let returned = 0;
  for (let i = 0; i < n; i++) {
    const q = vector(1_000_000 + i);
    let t0 = Date.now();
    const r = await env.VEC_SPIKE.query(q, { topK: 20, filter: { tenant_id: tenant }, returnMetadata: "indexed" });
    filtered.push(Date.now() - t0);
    returned += r.matches.length;
    leaked += r.matches.filter((m) => m.metadata?.tenant_id !== tenant).length;
    t0 = Date.now();
    const s = await env.VEC_SPIKE.query(q, { topK: 20, filter: { tenant_id: `t${i % 50}` }, returnMetadata: "indexed" });
    small.push(Date.now() - t0);
    leaked += s.matches.filter((m) => m.metadata?.tenant_id !== `t${i % 50}`).length;
  }
  const info = await env.VEC_SPIKE.describe();
  return successResponse(
    { index: info, bigTenant: { tenant, ms: summary(filtered), matchesPerQuery: returned / n }, smallTenants: { ms: summary(small) }, crossTenantMatches: leaked },
    requestId,
  );
}

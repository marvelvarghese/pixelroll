import { contextForTenant, controlScope } from "@saas/photos-db";
import { AdapterError, fileFromShards, readHedged, shardPiece, ShardsLost, streamOf, type ByteRange, type Coding, type Piece, type ReadSource, type StorageAdapter } from "@saas/storage-adapters";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { connectionAdapter, priorityOf } from "./objects.js";

// Reading a photo, wherever its bytes are (placement design §1; PXP-14): from its
// copies, the one likely to answer first before the others, and from its shards
// when no whole copy answers or there is none.
//
//   POST /v1/internal/tenants/{ten}/objects:read-first
//        {replicas: [{connectionId, path}], range?: {offset, length},
//         shards?: {k, m, sizeBytes, sha256, pieces: [{connectionId, path, index}]}}

export const READ_FIRST_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/objects:read-first$/;

/** How long each connection took to answer lately, as this isolate saw it. The probe's figure is from an hour ago and from somewhere else. */
const lately = new Map<string, number>();
const SLOW = 5_000;
function saw(id: string, ms: number | null): void {
  const was = lately.get(id);
  // One that failed is asked after those that did not, and is given another chance as others get slower.
  const now = ms ?? SLOW;
  lately.delete(id);
  lately.set(id, was === undefined ? now : was * 0.7 + now * 0.3);
  if (lately.size > 500) lately.delete(lately.keys().next().value!);
}
/** A shard that has not begun to answer by then is worked out from others instead. */
const SHARD_PATIENCE_MS = 2_500;

interface Asked {
  replicas: { connectionId: string; path: string }[];
  range?: { offset: number; length: number };
  shards?: Coding & { pieces: { connectionId: string; path: string; index: number }[] };
}

const whole = (n: unknown, min: number): n is number => Number.isSafeInteger(n) && (n as number) >= min;
const file = (r: { connectionId?: unknown; path?: unknown } | null): boolean => typeof r?.connectionId === "string" && typeof r.path === "string";

function read(body: unknown): Asked | string {
  const b = (body ?? {}) as { replicas?: unknown; range?: { offset?: unknown; length?: unknown }; shards?: Record<string, unknown> };
  const replicas = (Array.isArray(b.replicas) ? b.replicas : []).filter(file).slice(0, 8) as Asked["replicas"];
  const h = b.shards;
  const pieces = (Array.isArray(h?.pieces) ? h.pieces : []) as { index?: unknown; connectionId?: unknown; path?: unknown }[];
  if (h && !(whole(h.k, 1) && whole(h.m, 0) && whole(h.sizeBytes, 0) && typeof h.sha256 === "string" && pieces.length <= 60 && pieces.every((p) => file(p) && whole(p.index, 0)))) return "shards: {k, m, sizeBytes, sha256, pieces: [{connectionId, path, index}]}";
  if (replicas.length === 0 && !h) return "replicas: [{connectionId, path}]";
  if (b.range && !(whole(b.range.offset, 0) && whole(b.range.length, 1))) return "range: {offset, length}";
  return { replicas, ...(b.range ? { range: b.range as { offset: number; length: number } } : {}), ...(h ? { shards: h as unknown as NonNullable<Asked["shards"]> } : {}) };
}

export async function handleReadFirst(request: Request, env: Env, tenantId: string, requestId: string): Promise<Response> {
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  if (!ctx) return errorResponse("tenant_not_found", "No such tenant", 404, requestId);
  const asked = read(await request.json().catch(() => null));
  if (typeof asked === "string") return errorResponse("validation_failed", asked, 400, requestId);
  const priority = priorityOf(request);
  // Opened when it is its turn: a credential that is not needed is not asked for.
  const opened = new Map<string, Promise<StorageAdapter>>();
  const open = (id: string): Promise<StorageAdapter> => {
    if (!opened.has(id)) opened.set(id, connectionAdapter(env, ctx, id, requestId, { priority }).then((c) => c.adapter));
    return opened.get(id)!;
  };

  const ids = asked.replicas.map((r) => r.connectionId);
  const scope = controlScope(env, ctx);
  const [rows, health] =
    asked.replicas.length > 1
      ? await Promise.all([
          scope.select<{ id: string; breaker: string }>("storage_connection", { id: { in: ids } }, { columns: ["id", "breaker"] }),
          scope.select<{ connection_id: string; latency_ms: number | null }>("storage_connection_health", { connection_id: { in: ids } }, { columns: ["connection_id", "latency_ms"] }),
        ])
      : [[], []];
  const rank = (id: string): number => (rows.find((r) => r.id === id)?.breaker === "open" ? 1e6 : 0) + (lately.get(id) ?? health.find((h) => h.connection_id === id)?.latency_ms ?? 1_000);
  const sources: ReadSource[] = [...asked.replicas].sort((a, b) => rank(a.connectionId) - rank(b.connectionId)).map((r) => ({ id: r.connectionId, get: async (range) => (await open(r.connectionId)).get(r.path, range ? { range } : {}) }));
  if (asked.shards) sources.push(shardSource(asked.shards, open));

  try {
    const size = asked.shards?.sizeBytes;
    const w = await readHedged(sources, { ...(asked.range ? { range: asked.range } : {}), ...(size === undefined ? {} : { sizeBytes: size }), observe: (id, ms) => id !== SHARDS && saw(id, ms) });
    return new Response(w.response.body, { headers: { "content-type": w.response.headers.get("content-type") ?? "application/octet-stream", "x-pixelroll-replica": w.id, "x-pixelroll-replica-latency-ms": String(w.latencyMs) } });
  } catch {
    return errorResponse("not_found", "No copy answered with the bytes", 404, requestId);
  }
}
const SHARDS = "shards";

/** A photo's shards as if they were a copy of it. */
function shardSource(h: NonNullable<Asked["shards"]>, open: (id: string) => Promise<StorageAdapter>): ReadSource {
  const pieces = h.pieces.map((p): Piece => {
    const of = (range: { from: number; to: number }) => open(p.connectionId).then((a) => shardPiece(a, p.path, p.index, p.connectionId).read(range.from, range.to));
    return { index: p.index, id: p.connectionId, read: (from, to) => of({ from, to }) };
  });
  return {
    id: SHARDS,
    get: async (range?: ByteRange) => {
      const from = range?.offset ?? 0;
      const to = Math.min(h.sizeBytes, range?.length === undefined ? h.sizeBytes : from + range.length);
      const chunks = patiently(h, pieces, from, to);
      // Its first bytes, so that shards that cannot be read are an error and not a broken body.
      const first = to > from ? await chunks.next() : { done: true as const, value: undefined };
      const body = streamOf(
        (async function* () {
          if (first.done) return;
          yield first.value;
          yield* chunks;
        })(),
      );
      return new Response(body, { headers: { "content-length": String(to - from) } });
    },
  };
}

/** Goes round shards that are slow, as long as there are others; when there are not, slow ones are waited for. */
async function* patiently(c: Coding, pieces: Piece[], from: number, to: number): AsyncGenerator<Uint8Array> {
  const hurried = pieces.map((p): Piece => ({
    ...p,
    read: (a, b) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const body = p.read(a, b);
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new AdapterError("shards", 504, "slow to answer")), SHARD_PATIENCE_MS)));
      late.catch(() => body.then((x) => x.cancel()).catch(() => undefined));
      return Promise.race([body, late]).finally(() => clearTimeout(timer));
    },
  }));
  let at = from;
  try {
    for await (const chunk of fileFromShards(c, hurried, { offset: at, length: to - at })) {
      at += chunk.byteLength;
      yield chunk;
    }
  } catch (err) {
    if (!(err instanceof ShardsLost)) throw err;
    yield* fileFromShards(c, pieces, { offset: at, length: to - at });
  }
}

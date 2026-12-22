import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";

// PX-4 spike: thumbnails through the Images binding, served from the Cache
// API. The source is the original's bytes: from a storage connection once one
// exists, and until then from public sample photos (Wikimedia Commons), so the
// Images and cache legs can be measured on their own.

export const SAMPLE_SOURCES = [
  "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a8/Tour_Eiffel_Wikimedia_Commons.jpg/1920px-Tour_Eiffel_Wikimedia_Commons.jpg",
  "https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/Fronalpstock_big.jpg/1920px-Fronalpstock_big.jpg",
  "https://upload.wikimedia.org/wikipedia/commons/thumb/b/b6/Image_created_with_a_mobile_phone.png/1280px-Image_created_with_a_mobile_phone.png",
];

export const THUMB_SIZES = [160, 250, 360, 720] as const;
type ThumbSize = (typeof THUMB_SIZES)[number];

export interface ThumbTiming {
  cache: "hit" | "miss";
  sourceMs: number | null;
  transformMs: number | null;
  totalMs: number;
  bytes: number;
}

export interface ThumbDeps {
  cache: Pick<Cache, "match" | "put">;
  fetchSource: (url: string) => Promise<Response>;
  now: () => number;
}

export function defaultDeps(): ThumbDeps {
  return {
    cache: (globalThis as unknown as { caches: { default: Cache } }).caches.default,
    fetchSource: (url) => fetch(url, { headers: { "user-agent": "pixelroll-spike/0.1 (thumbnail latency)" } }),
    now: () => Date.now(),
  };
}

function cacheKey(org: string, n: number, size: number): Request {
  return new Request(`https://thumbs.pixelroll.internal/${encodeURIComponent(org)}/spike/${n}/${size}.webp`);
}

/** One thumbnail: cache first, else fetch the original, transform, cache. */
export async function renderThumb(
  env: Env,
  org: string,
  n: number,
  size: ThumbSize,
  deps: ThumbDeps,
): Promise<{ response: Response; timing: ThumbTiming }> {
  const started = deps.now();
  const key = cacheKey(org, n, size);
  const hit = await deps.cache.match(key);
  if (hit) {
    const bytes = Number(hit.headers.get("content-length") ?? 0);
    return { response: hit, timing: { cache: "hit", sourceMs: null, transformMs: null, totalMs: deps.now() - started, bytes } };
  }
  if (!env.IMAGES) throw new Error("Images binding is not bound");
  const src = await deps.fetchSource(SAMPLE_SOURCES[n % SAMPLE_SOURCES.length]!);
  if (!src.ok || !src.body) throw new Error(`source answered ${src.status}`);
  const sourceMs = deps.now() - started;
  const result = await env.IMAGES.input(src.body)
    .transform({ width: size, height: size, fit: "cover" })
    .output({ format: "image/webp", quality: 80 });
  const body = await result.response().arrayBuffer();
  const transformMs = deps.now() - started - sourceMs;
  const response = new Response(body, {
    headers: {
      "content-type": "image/webp",
      "content-length": String(body.byteLength),
      "cache-control": "private, max-age=2592000, immutable",
    },
  });
  await deps.cache.put(key, response.clone());
  return { response, timing: { cache: "miss", sourceMs, transformMs, totalMs: deps.now() - started, bytes: body.byteLength } };
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function summary(values: number[]) {
  return { n: values.length, p50: percentile(values, 50), p95: percentile(values, 95), max: values.length ? Math.max(...values) : null };
}

export function parseSize(raw: string | null): ThumbSize | null {
  const n = Number(raw ?? 250);
  return (THUMB_SIZES as readonly number[]).includes(n) ? (n as ThumbSize) : null;
}

/** GET …/photos/spike/thumbs/{n}?size=250: one thumbnail, with its timing in headers. */
export async function handleThumb(env: Env, org: string, n: number, sizeRaw: string | null, requestId: string, deps = defaultDeps()): Promise<Response> {
  const size = parseSize(sizeRaw);
  if (size === null) return errorResponse("bad_request", `size must be one of ${THUMB_SIZES.join(", ")}`, 400, requestId);
  try {
    const { response, timing } = await renderThumb(env, org, n, size, deps);
    const headers = new Headers(response.headers);
    headers.set("x-pixelroll-cache", timing.cache);
    headers.set("server-timing", [
      `total;dur=${timing.totalMs}`,
      ...(timing.sourceMs !== null ? [`source;dur=${timing.sourceMs}`] : []),
      ...(timing.transformMs !== null ? [`transform;dur=${timing.transformMs}`] : []),
    ].join(", "));
    return new Response(response.body, { status: 200, headers });
  } catch (err) {
    return errorResponse("upstream_error", String(err), 502, requestId);
  }
}

/**
 * POST …/photos/spike/thumbs:bench {count, size}: renders `count` thumbnails
 * cold (a fresh run id keys the cache) and then again warm, and returns
 * p50/p95 for each pass, measured inside the Worker.
 */
export async function handleBench(env: Env, org: string, body: unknown, requestId: string, deps = defaultDeps()): Promise<Response> {
  const b = (body ?? {}) as { count?: unknown; size?: unknown };
  const count = Math.min(Math.max(Number(b.count ?? 12), 1), 30);
  const size = parseSize(b.size === undefined ? null : String(b.size));
  if (size === null || !Number.isFinite(count)) return errorResponse("bad_request", "Invalid count or size", 400, requestId);
  const run = Math.floor(deps.now() / 1000) * 100;
  const cold: ThumbTiming[] = [];
  const warm: ThumbTiming[] = [];
  try {
    for (let i = 0; i < count; i++) cold.push((await renderThumb(env, org, run + i, size, deps)).timing);
    for (let i = 0; i < count; i++) warm.push((await renderThumb(env, org, run + i, size, deps)).timing);
  } catch (err) {
    return errorResponse("upstream_error", String(err), 502, requestId);
  }
  return successResponse(
    {
      size,
      count,
      cold: { total: summary(cold.map((t) => t.totalMs)), source: summary(cold.map((t) => t.sourceMs ?? 0)), transform: summary(cold.map((t) => t.transformMs ?? 0)), bytes: summary(cold.map((t) => t.bytes)) },
      warm: { total: summary(warm.map((t) => t.totalMs)), cacheHits: warm.filter((t) => t.cache === "hit").length },
    },
    requestId,
  );
}

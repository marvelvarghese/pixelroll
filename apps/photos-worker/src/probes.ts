import type { Env } from "./env.js";

// A 1×1 transparent PNG: the smallest real image the Images binding can read.
const PIXEL_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export interface ProbeResult {
  bound: boolean;
  ok: boolean;
  latencyMs?: number;
  detail?: unknown;
  error?: string;
}

function pixelStream(): ReadableStream<Uint8Array> {
  const bytes = Uint8Array.from(atob(PIXEL_PNG_B64), (c) => c.charCodeAt(0));
  return new Blob([bytes]).stream();
}

async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; latencyMs: number }> {
  const started = Date.now();
  const value = await fn();
  return { value, latencyMs: Date.now() - started };
}

/** One round trip to the index shard. */
export async function probeShard(env: Env): Promise<ProbeResult> {
  if (!env.DB_IDX_00) return { bound: false, ok: false };
  try {
    const { value, latencyMs } = await timed(() => env.DB_IDX_00!.prepare("SELECT 1 AS one").first<{ one: number }>());
    return { bound: true, ok: value?.one === 1, latencyMs };
  } catch (err) {
    return { bound: true, ok: false, error: String(err) };
  }
}

/** Reads the dimensions of a 1×1 PNG through the Images binding. */
export async function probeImages(env: Env): Promise<ProbeResult> {
  if (!env.IMAGES) return { bound: false, ok: false };
  try {
    const { value, latencyMs } = await timed(() => env.IMAGES!.info(pixelStream()));
    const ok = "width" in value ? value.width === 1 && value.height === 1 : value.format === "image/svg+xml";
    return { bound: true, ok, latencyMs, detail: value };
  } catch (err) {
    return { bound: true, ok: false, error: String(err) };
  }
}

/** The Media binding needs a video to do anything; the spike checks it is bound. */
export function probeMedia(env: Env): ProbeResult {
  const bound = Boolean(env.MEDIA && typeof env.MEDIA.input === "function");
  return { bound, ok: bound };
}

export async function probeStorageHub(env: Env, org: string, requestId: string): Promise<ProbeResult> {
  if (!env.STORAGE_HUB_WORKER) return { bound: false, ok: false };
  try {
    const { value, latencyMs } = await timed(() =>
      env.STORAGE_HUB_WORKER!.fetch(`https://storage-hub.internal/v1/organizations/${org}/storage/health`, {
        headers: { "x-request-id": requestId, "x-internal-actor": "photos-worker" },
      }),
    );
    const body = (await value.json().catch(() => null)) as { data?: unknown } | null;
    return { bound: true, ok: value.ok, latencyMs, detail: body?.data };
  } catch (err) {
    return { bound: true, ok: false, error: String(err) };
  }
}

import { pingDb, SHARD_COUNT, type ShardBinding, type ShardEnv } from "@saas/photos-db";
import type { ProbeResult } from "@saas/contracts/photos";
import type { Env } from "./env.js";

export type { ProbeResult };

// A 1×1 transparent PNG: the smallest real image the Images binding can read.
const PIXEL_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function pixelStream(): ReadableStream<Uint8Array> {
  const bytes = Uint8Array.from(atob(PIXEL_PNG_B64), (c) => c.charCodeAt(0));
  return new Blob([bytes]).stream();
}

export async function probeDb(db: D1Database | undefined): Promise<ProbeResult> {
  if (!db) return { bound: false, ok: false };
  try {
    return { bound: true, ok: true, latencyMs: await pingDb(db) };
  } catch (err) {
    return { bound: true, ok: false, error: String(err) };
  }
}

export function probeIndexShards(env: ShardEnv): Promise<ProbeResult[]> {
  return Promise.all(Array.from({ length: SHARD_COUNT }, (_, i) => probeDb(env[`DB_IDX_0${i}` as ShardBinding])));
}

/** Reads the dimensions of a 1×1 PNG through the Images binding. */
export async function probeImages(env: Env): Promise<ProbeResult> {
  if (!env.IMAGES) return { bound: false, ok: false };
  const started = Date.now();
  try {
    const value = await env.IMAGES.info(pixelStream());
    const ok = "width" in value ? value.width === 1 && value.height === 1 : false;
    return { bound: true, ok, latencyMs: Date.now() - started };
  } catch (err) {
    return { bound: true, ok: false, error: String(err) };
  }
}

/** The Media binding needs a video to do anything; health checks it is bound. */
export function probeMedia(env: Env): ProbeResult {
  const bound = Boolean(env.MEDIA && typeof env.MEDIA.input === "function");
  return { bound, ok: bound };
}

export async function probeStorageHub(env: Env, org: string, requestId: string): Promise<ProbeResult> {
  if (!env.STORAGE_HUB_WORKER) return { bound: false, ok: false };
  const started = Date.now();
  try {
    const res = await env.STORAGE_HUB_WORKER.fetch(`https://storage-hub.internal/v1/organizations/${org}/storage/health`, {
      headers: { "x-request-id": requestId, "x-internal-actor": "photos-worker" },
    });
    const body = (await res.json().catch(() => null)) as { data?: { status?: string } } | null;
    return { bound: true, ok: res.ok && body?.data?.status === "ok", latencyMs: Date.now() - started };
  } catch (err) {
    return { bound: true, ok: false, error: String(err) };
  }
}

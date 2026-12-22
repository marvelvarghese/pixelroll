import type { Env } from "./env.js";
import { readFirst, writeCopies } from "./adapters/copies.js";
import { DriveAdapter } from "./adapters/gdrive.js";
import { S3Adapter } from "./adapters/s3.js";
import { scrubAll } from "./adapters/scrub.js";
import { sha256Hex } from "./adapters/sigv4.js";
import type { StorageAdapter } from "./adapters/types.js";
import { errorResponse, successResponse } from "./http.js";

const MAX_SPIKE_BYTES = 25 * 1024 * 1024;

/** The spike's connections, from stage secrets. Empty when none is set. */
export function spikeAdapters(env: Env): StorageAdapter[] {
  const out: StorageAdapter[] = [];
  if (env.SPIKE_S3_ENDPOINT && env.SPIKE_S3_BUCKET && env.SPIKE_S3_ACCESS_KEY_ID && env.SPIKE_S3_SECRET_ACCESS_KEY) {
    out.push(
      new S3Adapter({
        endpoint: env.SPIKE_S3_ENDPOINT,
        bucket: env.SPIKE_S3_BUCKET,
        region: env.SPIKE_S3_REGION ?? "auto",
        accessKeyId: env.SPIKE_S3_ACCESS_KEY_ID,
        secretAccessKey: env.SPIKE_S3_SECRET_ACCESS_KEY,
        rootPath: "pixelroll-spike",
      }),
    );
  }
  if (env.SPIKE_DRIVE_CLIENT_ID && env.SPIKE_DRIVE_CLIENT_SECRET && env.SPIKE_DRIVE_REFRESH_TOKEN && env.SPIKE_DRIVE_FOLDER_ID) {
    out.push(
      new DriveAdapter({
        folderId: env.SPIKE_DRIVE_FOLDER_ID,
        refresh: {
          clientId: env.SPIKE_DRIVE_CLIENT_ID,
          clientSecret: env.SPIKE_DRIVE_CLIENT_SECRET,
          refreshToken: env.SPIKE_DRIVE_REFRESH_TOKEN,
        },
      }),
    );
  }
  return out;
}

interface CopyRef {
  p: string; // provider
  c: string; // connection label
  path: string;
  k: string | null; // provider checksum at write
  s: number; // size at write
  h: string; // sha-256 of the bytes written
}

function encodeRefs(refs: CopyRef[]): string {
  return btoa(JSON.stringify(refs)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeRefs(id: string): CopyRef[] | null {
  try {
    const json = atob(id.replace(/-/g, "+").replace(/_/g, "/"));
    const refs = JSON.parse(json) as CopyRef[];
    return Array.isArray(refs) && refs.every((r) => typeof r.path === "string" && typeof r.c === "string") ? refs : null;
  } catch {
    return null;
  }
}

/** POST …/storage/spike/copies: the body is written to every connection. */
export async function handleSpikeWrite(request: Request, env: Env, requestId: string, adapters = spikeAdapters(env)): Promise<Response> {
  if (adapters.length === 0) {
    return errorResponse("no_connections", "No spike connections are configured on this environment", 409, requestId);
  }
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength === 0) return errorResponse("bad_request", "Empty body", 400, requestId);
  if (body.byteLength > MAX_SPIKE_BYTES) return errorResponse("payload_too_large", "Spike uploads are capped at 25 MB", 413, requestId);
  const contentType = request.headers.get("content-type") ?? "application/octet-stream";
  const key = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}`;
  const replicas = await writeCopies(adapters, key, body, contentType);
  const sha = await sha256Hex(body);
  const okRefs: CopyRef[] = replicas
    .filter((r) => r.ok && r.stored)
    .map((r) => ({ p: r.provider, c: r.connection, path: r.stored!.path, k: r.stored!.providerChecksum, s: r.stored!.sizeBytes, h: sha }));
  return successResponse(
    { id: okRefs.length ? encodeRefs(okRefs) : null, key, sizeBytes: body.byteLength, copies: `${okRefs.length} of ${adapters.length}`, replicas },
    requestId,
    okRefs.length === adapters.length ? 201 : 207,
  );
}

/** GET …/storage/spike/copies/{id}: the first replica to answer wins. */
export async function handleSpikeRead(id: string, env: Env, requestId: string, adapters = spikeAdapters(env)): Promise<Response> {
  const refs = decodeRefs(id);
  if (!refs) return errorResponse("bad_request", "Invalid copy id", 400, requestId);
  const byLabel = new Map(adapters.map((a) => [a.label, a]));
  const replicas = refs.flatMap((r) => (byLabel.has(r.c) ? [{ adapter: byLabel.get(r.c)!, path: r.path }] : []));
  if (replicas.length === 0) return errorResponse("not_found", "No configured connection holds this copy", 404, requestId);
  try {
    const winner = await readFirst(replicas);
    const headers = new Headers(winner.response.headers);
    headers.set("x-pixelroll-replica", winner.connection);
    headers.set("x-pixelroll-replica-latency-ms", String(winner.latencyMs));
    headers.set("x-request-id", requestId);
    return new Response(winner.response.body, { status: 200, headers });
  } catch {
    return errorResponse("not_found", "No replica answered with the bytes", 404, requestId);
  }
}

function resolve(id: string, adapters: StorageAdapter[]) {
  const refs = decodeRefs(id);
  if (!refs) return null;
  const byLabel = new Map(adapters.map((a) => [a.label, a]));
  return refs.flatMap((r) => (byLabel.has(r.c) ? [{ ref: r, adapter: byLabel.get(r.c)! }] : []));
}

/** POST …/storage/spike/copies/{id}:scrub[?deep=1]: one scrub pass over every copy. */
export async function handleSpikeScrub(id: string, deep: boolean, env: Env, requestId: string, adapters = spikeAdapters(env)): Promise<Response> {
  const found = resolve(id, adapters);
  if (!found) return errorResponse("bad_request", "Invalid copy id", 400, requestId);
  if (found.length === 0) return errorResponse("not_found", "No configured connection holds this copy", 404, requestId);
  const results = await scrubAll(
    found.map(({ ref, adapter }) => ({ adapter, path: ref.path, providerChecksum: ref.k, sizeBytes: ref.s, sha256: ref.h })),
    deep,
  );
  const healthy = results.filter((r) => r.state === "ok").length;
  return successResponse(
    { deep, copies: `${healthy} of ${results.length} verified`, replicaState: healthy === results.length ? "ok" : healthy === 1 ? "last_copy" : healthy === 0 ? "lost" : "under", results },
    requestId,
  );
}

/**
 * POST …/storage/spike/copies/{id}:corrupt {connection}: the scrub drill.
 * Overwrites one replica with the same number of different bytes, so only a
 * checksum, not a size, can tell.
 */
export async function handleSpikeCorrupt(id: string, body: unknown, env: Env, requestId: string, adapters = spikeAdapters(env)): Promise<Response> {
  const found = resolve(id, adapters);
  if (!found) return errorResponse("bad_request", "Invalid copy id", 400, requestId);
  const connection = (body as { connection?: unknown } | null)?.connection;
  const target = found.find((f) => f.ref.c === connection);
  if (!target) return errorResponse("not_found", "No such replica", 404, requestId);
  const bytes = new Uint8Array(target.ref.s);
  crypto.getRandomValues(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const stored = await target.adapter.overwrite(target.ref.path, bytes, "application/octet-stream");
  return successResponse({ corrupted: target.ref.c, path: stored.path, sizeBytes: stored.sizeBytes }, requestId);
}

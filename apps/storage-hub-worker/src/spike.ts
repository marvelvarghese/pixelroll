import type { Env } from "./env.js";
import { readFirst, writeCopies } from "./adapters/copies.js";
import { DriveAdapter } from "./adapters/gdrive.js";
import { S3Adapter } from "./adapters/s3.js";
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
  const okRefs = replicas.filter((r) => r.ok && r.stored).map((r) => ({ p: r.provider, c: r.connection, path: r.stored!.path }));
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

import type { PhotoProof } from "@saas/contracts/photos";

// photos-worker's calls to storage-hub's internal object routes.

export interface StoredObject {
  path: string;
  providerChecksum: string | null;
  checksumKind: "md5" | "etag" | "sha256" | "sha1" | "content_hash" | "quickxor";
  sizeBytes: number;
  modifiedAt?: number | null;
}

/** How urgent a call is: a person is waiting (the default), a copy is being repaired, or it can wait. */
export type StoragePriority = "interactive" | "repair" | "background";
const pace = (p: StoragePriority | undefined): Record<string, string> => (p ? { "x-storage-priority": p } : {});

const BASE = "https://storage-hub.internal";
const headers = (requestId: string, extra: Record<string, string> = {}) => ({ "x-internal-actor": "photos-worker", "x-request-id": requestId, ...extra });

export class StorageCallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`storage-hub: ${code} (${status})`);
  }
}

async function fail(res: Response): Promise<never> {
  const b = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
  throw new StorageCallError(res.status, b?.error?.code ?? "upstream_error");
}

/** Writes a file under `key`; with `replace`, over the one at that path when it is still there. */
export async function putObject(hub: Fetcher, tenantId: string, connectionId: string, key: string, body: Uint8Array, contentType: string, requestId: string, priority?: StoragePriority, replace?: string): Promise<StoredObject> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/connections/${connectionId}/objects?key=${encodeURIComponent(key)}${replace ? `&path=${encodeURIComponent(replace)}` : ""}`, {
    method: "PUT",
    headers: headers(requestId, { "content-type": contentType, ...pace(priority) }),
    body: new Uint8Array(body),
  });
  if (!res.ok) return fail(res);
  return ((await res.json()) as { data: StoredObject }).data;
}

/** Whether each of these photos is stored as its rules ask now, its providers asked. One that is not there is not in the answer. */
export async function prove(hub: Fetcher, tenantId: string, assetIds: string[], requestId: string): Promise<Record<string, Pick<PhotoProof, "proven" | "why" | "copies">>> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/assets:prove`, { method: "POST", headers: headers(requestId, { "content-type": "application/json" }), body: JSON.stringify({ assetIds }) });
  if (!res.ok) return fail(res);
  return ((await res.json()) as { data: Record<string, Pick<PhotoProof, "proven" | "why" | "copies">> }).data;
}

export async function readFirst(hub: Fetcher, tenantId: string, from: Sources, requestId: string, priority?: StoragePriority, range?: { offset: number; length: number }): Promise<Response> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/objects:read-first`, {
    method: "POST",
    headers: headers(requestId, { "content-type": "application/json", ...pace(priority) }),
    body: JSON.stringify({ replicas: from.replicas, ...(from.shards ? { shards: from.shards } : {}), ...(range ? { range } : {}) }),
  });
  if (!res.ok) return fail(res);
  return res;
}

/** What the provider reports for an object now; null when it is gone. */
export async function headObject(hub: Fetcher, tenantId: string, connectionId: string, path: string, requestId: string, priority?: StoragePriority): Promise<StoredObject | null> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/connections/${connectionId}/objects?path=${encodeURIComponent(path)}&head=1`, {
    headers: headers(requestId, pace(priority)),
  });
  if (res.status === 404) return null;
  if (!res.ok) return fail(res);
  return ((await res.json()) as { data: StoredObject }).data;
}

export interface StoreResult {
  wanted: number;
  copies: { connectionId: string; path: string; providerChecksum: string | null; checksumKind: string; sizeBytes: number }[];
  failed: { connectionId: string; error: string }[];
  /** Why there are fewer copies than wanted, for each that has nowhere to go. */
  reasons?: string[];
  /** Its policy wants one of them locked at its provider, which the keeper does. */
  lock?: true;
  /** Its policy wants it cut into shards, which the keeper does too. */
  shards?: true;
}
/** One of a photo's shards, for `readFirst`. */
export interface ShardFile {
  connectionId: string;
  path: string;
  index: number;
}
/** Where a file can be read: whole copies, or shards of it. */
export interface Sources {
  replicas: { connectionId: string; path: string }[];
  shards?: { k: number; m: number; sizeBytes: number; sha256: string; pieces: ShardFile[] };
}

/** What a policy's rules ask about a photo, before it has a row. */
export interface PlacementFacts {
  libraryId: string;
  kind: string;
  mime: string;
  ownerId: string;
  takenAt: number;
  favourite: boolean;
  albumIds?: string[];
}

/** Places and writes an asset's original copies (storage-hub chooses where). */
export async function storeOriginal(hub: Fetcher, tenantId: string, assetId: string, key: string, body: Uint8Array, contentType: string, facts: PlacementFacts, requestId: string, priority?: StoragePriority): Promise<StoreResult> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/assets/${assetId}:store?key=${encodeURIComponent(key)}&facts=${encodeURIComponent(JSON.stringify(facts))}`, {
    method: "POST",
    headers: headers(requestId, { "content-type": contentType, ...pace(priority) }),
    body: new Uint8Array(body),
  });
  if (res.status === 502) return ((await res.json()) as { data: StoreResult }).data;
  if (!res.ok) return fail(res);
  return ((await res.json()) as { data: StoreResult }).data;
}

/** Deletes a file; one that is already gone is no error. `size` gives its bytes back to the connection's limit. */
export async function deleteObject(hub: Fetcher, tenantId: string, connectionId: string, path: string, size: number, requestId: string): Promise<void> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/connections/${connectionId}/objects?path=${encodeURIComponent(path)}&size=${size}`, { method: "DELETE", headers: headers(requestId, pace("background")) });
  if (!res.ok) await fail(res);
}

/** What storage-hub's own objects keep of a workspace that ends; false while there is more. */
export async function endTenant(hub: Fetcher, tenantId: string, requestId: string): Promise<{ done: boolean; soon?: boolean }> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}:ended`, { method: "POST", headers: headers(requestId) });
  if (!res.ok) return fail(res);
  return ((await res.json()) as { data: { done: boolean; soon?: boolean } }).data;
}

/** Is the file index of a connection as the connection was at `since`? With `start`, it is asked to look. */
export async function lookAtFiles(hub: Fetcher, tenantId: string, connectionId: string, since: number, start: boolean, requestId: string): Promise<{ ready: boolean; error: string | null }> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/connections/${connectionId}/files:look`, { method: "POST", headers: headers(requestId, { "content-type": "application/json" }), body: JSON.stringify({ since, start }) });
  if (!res.ok) return fail(res);
  return ((await res.json()) as { data: { ready: boolean; error: string | null } }).data;
}

/** What a file on a connection is, read to its end; or where to go on, for a very large one. */
export type Digest = { more: Record<string, unknown> } | { file: StoredObject; sha1: string; sha256: string };
export async function digestObject(hub: Fetcher, tenantId: string, connectionId: string, path: string, more: Record<string, unknown> | null, requestId: string): Promise<Digest> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/connections/${connectionId}/objects:digest`, { method: "POST", headers: headers(requestId, { "content-type": "application/json" }), body: JSON.stringify({ path, more }) });
  if (!res.ok) return fail(res);
  return ((await res.json()) as { data: Digest }).data;
}

/** A large upload, as storage-hub's session has it (upload-session.ts there). */
export interface SessionStatus {
  phase: "open" | "checking" | "stored" | "failed";
  sizeBytes: number;
  partBytes: number;
  receivedBytes: number;
  parts: number[] | null;
  direct: boolean;
  sendBytes: number;
  expiresAt: number;
  error: { code: string; message: string } | null;
  file: { path: string; providerChecksum: string | null; checksumKind: string; sizeBytes: number; sha1: string; sha256: string | null } | null;
}

export type SessionAnswer<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string; details: Record<string, unknown> };

/** Asks about, or acts on, one large upload. A refusal is an answer, not an exception: it is mostly for the person. */
export async function uploadSession<T = SessionStatus>(hub: Fetcher, tenantId: string, uploadId: string, what: "GET" | "quiet" | "DELETE" | "open" | "links" | "complete" | "forget", requestId: string, body?: unknown): Promise<SessionAnswer<T>> {
  const reads = what === "GET" || what === "quiet" || what === "DELETE";
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/uploads/${uploadId}${what === "quiet" ? "?quiet=1" : reads || what === "open" ? "" : `/${what}`}`, {
    method: what === "DELETE" ? "DELETE" : reads ? "GET" : "POST",
    headers: headers(requestId, { "content-type": "application/json" }),
    ...(reads ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  return sessionAnswer<T>(res);
}

/**
 * What to do with bytes that are held already, and with a part that does not
 * come whole. `skip` them and drop it; `keep` skips them and keeps it; `exact`
 * refuses them and keeps it.
 */
export type AppendMode = "skip" | "keep" | "exact";

/** Passes bytes on to an upload as they come. */
export async function uploadContent(hub: Fetcher, tenantId: string, uploadId: string, offset: number, mode: AppendMode, body: ReadableStream | null, requestId: string): Promise<SessionAnswer<SessionStatus>> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/uploads/${uploadId}/content?offset=${offset}&mode=${mode}`, { method: "PUT", headers: headers(requestId), body, ...(body ? { duplex: "half" } : {}) } as RequestInit);
  return sessionAnswer(res);
}

async function sessionAnswer<T>(res: Response): Promise<SessionAnswer<T>> {
  const b = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null;
  if (res.ok && b && !b.error) return { ok: true, data: b.data as T };
  return { ok: false, status: res.ok ? 502 : res.status, code: b?.error?.code ?? "upstream_error", message: b?.error?.message ?? "The storage did not answer", details: b?.error?.details ?? {} };
}

/** Tells the keeper there are photos in the repair queue. It looks by itself now and then, so a call that fails loses nothing but time. */
export async function wakeKeeper(hub: Fetcher | undefined, tenantId: string, requestId: string, survey?: string): Promise<void> {
  await hub?.fetch(`${BASE}/v1/internal/tenants/${tenantId}/placement:wake`, { method: "POST", headers: headers(requestId, { "content-type": "application/json" }), body: JSON.stringify(survey ? { survey } : {}) }).catch(() => undefined);
}

export interface ScrubCounts {
  checked: number;
  ok: number;
  missing: number;
  mismatch: number;
  errors: number;
}

/** Looks at a page of a tenant's copies; `after` is null when it was the last. */
export async function scrubPage(hub: Fetcher, tenantId: string, job: { runId: string; kind: "full" | "sample"; after: string; counts: ScrubCounts }, requestId: string): Promise<{ after: string | null; counts: ScrubCounts }> {
  const res = await hub.fetch(`${BASE}/v1/internal/tenants/${tenantId}/scrubs:page`, { method: "POST", headers: headers(requestId, { "content-type": "application/json" }), body: JSON.stringify(job) });
  if (!res.ok) return fail(res);
  return ((await res.json()) as { data: { after: string | null; counts: ScrubCounts } }).data;
}

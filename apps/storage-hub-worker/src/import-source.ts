import { contextForTenant } from "@saas/photos-db";
import { AdapterError, hasherFor, provesContent, restoreHasher, savableHasher, type StorageAdapter, type StoredObject } from "@saas/storage-adapters";
import type { Env } from "./env.js";
import { indexer } from "./file-indexer.js";
import { errorResponse, successResponse } from "./http.js";
import { connectionAdapter, refusal } from "./objects.js";
import { PRIORITY } from "./governor.js";

// What an import asks about a connection it brings photos in from (import
// design §2; PXM-1). Internal: photos-worker has checked who is asking. Nothing
// here writes to the connection.
//
//   POST /v1/internal/tenants/{ten}/connections/{con}/files:look       {since, start?}
//        is the file index as the connection was at `since`, or later? With `start`, it is asked to look
//   POST /v1/internal/tenants/{ten}/connections/{con}/objects:digest   {path, more?}
//        a file read to its end: what it is, and its hashes. A very large one takes several calls: `more` goes on

export const IMPORT_SOURCE_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/connections\/(con_[0-9A-HJKMNP-TV-Z]{26})\/(files:look|objects:digest)$/;

/** Up to this a file is read in one call, with the platform's own hashes. */
const ONE_CALL = 2 * 1024 ** 3;
/** A larger one goes this far in each, with hashes that can be put down and taken up. */
const A_CALL = 512 * 1024 ** 2;
const LIFE_SECONDS = 20 * 60;

/** Where reading a very large file goes on. */
interface More {
  at: number;
  sha1: string;
  sha256: string;
  seen: { sizeBytes: number; checksum: string | null; modifiedAt: number | null };
}

const seenAs = (o: StoredObject): More["seen"] => ({ sizeBytes: o.sizeBytes, checksum: o.providerChecksum, modifiedAt: o.modifiedAt ?? null });
const same = (a: More["seen"], b: More["seen"]) => a.sizeBytes === b.sizeBytes && a.checksum === b.checksum && a.modifiedAt === b.modifiedAt;

function readMore(v: unknown): More | null {
  const m = v as More | null;
  return m && Number.isSafeInteger(m.at) && m.at > 0 && typeof m.sha1 === "string" && typeof m.sha256 === "string" && typeof m.seen === "object" && m.seen !== null ? m : null;
}

async function through(res: Response, take: (b: Uint8Array) => void): Promise<number> {
  let n = 0;
  const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader();
  for (;;) {
    const part = await reader?.read();
    if (!part || part.done) return n;
    take(part.value);
    n += part.value.byteLength;
  }
}

class Changed extends Error {}
class Gone extends Error {}

export async function digest(a: StorageAdapter, path: string, more: More | null, most = { oneCall: ONE_CALL, aCall: A_CALL }): Promise<{ more: More } | { file: StoredObject; sha1: string; sha256: string }> {
  const file = await a.head(path);
  if (!file) throw new Gone();
  if (more && !same(more.seen, seenAs(file))) throw new Changed();
  // A checksum its provider gives proves that these are its bytes; elsewhere it is asked again after.
  const after = async () => {
    const now = await a.head(path);
    if (!now) throw new Gone();
    if (!same(seenAs(file), seenAs(now))) throw new Changed();
  };
  if (file.sizeBytes <= most.oneCall) {
    const [sha1, sha256, own] = [hasherFor("sha1"), hasherFor("sha256"), hasherFor(file.checksumKind)];
    const res = await a.get(path);
    if (!res) throw new Gone();
    const n = await through(res, (b) => (sha1.update(b), sha256.update(b), own.update(b)));
    if (n !== file.sizeBytes) throw new AdapterError(a.provider, 502, `read ${n} of ${file.sizeBytes} bytes`, { code: "unavailable" });
    const proven = provesContent(file, { providerHash: own.digest() });
    if (proven === false) throw new Changed();
    if (proven === null) await after();
    return { file, sha1: sha1.digest(), sha256: sha256.digest() };
  }
  const [sha1, sha256] = more ? [restoreHasher("sha1", more.sha1), restoreHasher("sha256", more.sha256)] : [savableHasher("sha1"), savableHasher("sha256")];
  const from = more?.at ?? 0;
  const length = Math.min(most.aCall, file.sizeBytes - from);
  const res = await a.get(path, { range: { offset: from, length } });
  if (!res) throw new Gone();
  const n = await through(res, (b) => (sha1.update(b), sha256.update(b)));
  if (n !== length) throw new AdapterError(a.provider, 502, `read ${n} of ${length} bytes`, { code: "unavailable" });
  if (from + n < file.sizeBytes) return { more: { at: from + n, sha1: sha1.save(), sha256: sha256.save(), seen: seenAs(file) } };
  await after();
  return { file, sha1: sha1.digest(), sha256: sha256.digest() };
}

export async function handleImportSource(request: Request, env: Env, tenantId: string, connectionId: string, what: string, requestId: string): Promise<Response> {
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  if (!ctx) return errorResponse("tenant_not_found", "No such tenant", 404, requestId);
  const b = ((await request.json().catch(() => null)) ?? {}) as { since?: unknown; start?: unknown; path?: unknown; more?: unknown };
  if (what === "files:look") {
    const s = await indexer(env, ctx, connectionId, b.start === true ? { op: "scan", full: false } : { op: "ensure" });
    const { phase, listedAt, currentAt } = s?.state ?? { phase: "start", listedAt: null, currentAt: null };
    return successResponse({ ready: listedAt !== null && phase === "idle" && (currentAt ?? 0) >= Number(b.since ?? 0), error: s?.error ?? null }, requestId);
  }
  if (typeof b.path !== "string" || !b.path || b.path.length > 1024) return errorResponse("validation_failed", "path: a file", 400, requestId);
  try {
    const { adapter } = await connectionAdapter(env, ctx, connectionId, requestId, { priority: PRIORITY.background, minSeconds: LIFE_SECONDS });
    return successResponse(await digest(adapter, b.path, readMore(b.more)), requestId);
  } catch (err) {
    if (err instanceof Gone) return errorResponse("not_found", "Object not found", 404, requestId);
    if (err instanceof Changed) return errorResponse("source_changed", "The file was changed while it was read", 409, requestId);
    return refusal(err, requestId);
  }
}

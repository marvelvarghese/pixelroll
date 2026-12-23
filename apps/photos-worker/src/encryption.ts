import type { EncryptedUpload, LibraryEncryption } from "@saas/contracts/photos";
import { contextForTenant, controlScope, editableAssets, indexScope, listTenantIds, newId, parseAiOptin, plainAssets, type IndexScope, type TenantContext } from "@saas/photos-db";
import { sourcesOf, type AssetRow } from "./assets.js";
import { access, change } from "./changes.js";
import type { Env } from "./env.js";
import { emit } from "./events.js";
import { errorResponse, successResponse } from "./http.js";
import { bodyOf, open, openLibrary } from "./open.js";
import { derivativeRows, writeMade } from "./pipeline.js";
import { StorageCallError } from "./storage-client.js";
import { move } from "./trash.js";
import { readUpload } from "./upload.js";

// Libraries that are encrypted in people's own apps (placement design §4;
// PXP-13). The cryptography is in @saas/sdk (photo-encryption.ts) and none of it
// is here: this server keeps a wrapped key it cannot open and files it cannot
// read. What it does is to hold everyone to it:
//
//   - what comes to such a library is an encrypted file, by its header and its
//     size, or it is refused: an app that forgot to encrypt stores nothing;
//   - a body that holds anything but the wrapped key is refused, so that a
//     passphrase or a key sent by mistake is not written down;
//   - what needs to read a photo does not run on one: no metadata, thumbnails,
//     search or AI from the file, no shared links, no Immich server.
//
//   GET|PUT …/photos/libraries/{lib}/encryption      PUT by its owner: while it is empty, or the same key under a new passphrase
//           Becoming encrypted needs ENCRYPTED_LIBRARIES to be "true", here and in POST …/photos/libraries
//   PUT     …/photos/assets/{ast}/encrypted/thumbnail | preview     ?width=&height=   body: the encrypted file

const LIB = "(lib_[0-9A-HJKMNP-TV-Z]{26})";
export const ENCRYPTION_RE = new RegExp(`^/v1/organizations/([^/]+)/photos/libraries/${LIB}/encryption$`);
export const ENCRYPTED_STILL_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets\/(ast_[0-9A-HJKMNP-TV-Z]{26})\/encrypted\/(thumbnail|preview)$/;

export const ENCRYPTED_TYPE = "application/octet-stream";
const MIN_ITERATIONS = 600_000;
const MAX_ITERATIONS = 10_000_000;
const MAX_STILL = 5 * 1024 * 1024;
const MAX_METADATA = 12_000;
const HEX = (n: number) => new RegExp(`^[0-9a-f]{${n}}$`);
const [HEX16, HEX32, HEX40] = [HEX(16), HEX(32), HEX(40)];

function bytesOf(v: unknown): Uint8Array | null {
  if (typeof v !== "string" || v.length > MAX_METADATA) return null;
  try {
    return Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
const only = (o: Record<string, unknown>, keys: string[]): boolean => Object.keys(o).every((k) => keys.includes(k));

/**
 * Whether libraries can become encrypted here. Off unless it is switched on: it is
 * not offered before people from outside have reviewed the encryption. Only what
 * makes a library encrypted asks. One that is encrypted is opened, read, added to
 * and given a new passphrase whatever this says, and the sweep below goes on.
 */
export const mayEncrypt = (env: Env): boolean => env.ENCRYPTED_LIBRARIES === "true";
const notOffered = (requestId: string) => errorResponse("feature_off", "Encrypted libraries are not offered here yet", 409, requestId);

/** A library is encrypted only after its owner said that they know what is lost with the key, and have it somewhere. Held to here, so that no app can leave it out. */
const notSaved = (requestId: string) =>
  errorResponse("consent_required", "If the passphrase and the recovery key are both lost, the photos in this library are lost, and PixelRoll cannot help. Have the person save the recovery key and say so, then send recoveryKeySaved: true", 409, requestId);

/** What a client sends of its library's key, or what is wrong with it. Never says what was in it. */
export function readEncryption(v: unknown): LibraryEncryption | string {
  const b = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const kdf = (b.kdf && typeof b.kdf === "object" ? b.kdf : {}) as Record<string, unknown>;
  if (!only(b, ["keyId", "keyCheck", "kdf", "wrappedKey"]) || !only(kdf, ["name", "hash", "iterations", "salt"])) return "only keyId, keyCheck, kdf and wrappedKey; a passphrase or a key is never to be sent";
  if (typeof b.keyId !== "string" || !HEX16.test(b.keyId)) return "keyId: 16 hex digits";
  if (typeof b.keyCheck !== "string" || !HEX32.test(b.keyCheck)) return "keyCheck: 32 hex digits";
  if (kdf.name !== "PBKDF2" || kdf.hash !== "SHA-256") return "kdf: PBKDF2 with SHA-256";
  if (!Number.isInteger(kdf.iterations) || (kdf.iterations as number) < MIN_ITERATIONS || (kdf.iterations as number) > MAX_ITERATIONS) return `kdf.iterations: ${MIN_ITERATIONS} or more`;
  const salt = bytesOf(kdf.salt);
  if (!salt || salt.byteLength < 16 || salt.byteLength > 64) return "kdf.salt: 16 to 64 bytes in base64";
  // A nonce, the key and a tag. A bare key would be 32 bytes.
  if (bytesOf(b.wrappedKey)?.byteLength !== 60) return "wrappedKey: the wrapped key, 60 bytes in base64";
  return { keyId: b.keyId, keyCheck: b.keyCheck, kdf: { name: "PBKDF2", hash: "SHA-256", iterations: kdf.iterations as number, salt: kdf.salt as string }, wrappedKey: b.wrappedKey as string };
}

interface EncryptionRow {
  library_id: string;
  key_id: string;
  key_check: string;
  kdf: string;
  wrapped_key: string;
}
const wire = (r: EncryptionRow): LibraryEncryption => ({ keyId: r.key_id, keyCheck: r.key_check, kdf: JSON.parse(r.kdf) as LibraryEncryption["kdf"], wrappedKey: r.wrapped_key });
export const encryptionStatement = (env: Env, ctx: TenantContext, libraryId: string, e: LibraryEncryption, by: string, now: number): D1PreparedStatement =>
  controlScope(env, ctx).insertStatement("photos_library_encryption", { library_id: libraryId, key_id: e.keyId, key_check: e.keyCheck, kdf: JSON.stringify(e.kdf), wrapped_key: e.wrappedKey, created_by: by, created_at: now, updated_at: now });

/** Of these photos, those that are encrypted. */
export async function encryptedAssets(s: IndexScope, ids: string[]): Promise<Set<string>> {
  return new Set(ids.length ? (await s.select<{ asset_id: string }>("photos_asset_encryption", { asset_id: { in: ids } }, { columns: ["asset_id"] })).map((r) => r.asset_id) : []);
}

export async function handleEncryption(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const c = controlScope(env, o.ctx);
  const row = await c.first<EncryptionRow>("photos_library_encryption", { library_id: lib, withdrawn_at: null });
  // Everyone in the library may have it: they need it to open the library, and it is worth nothing without the passphrase.
  if (request.method === "GET") return row ? successResponse(wire(row), requestId) : errorResponse("not_found", "This library is not encrypted", 404, requestId);
  if (o.viewer.libraries.get(lib) !== "owner") return errorResponse("library_forbidden", "Only the library's owner can change this", 403, requestId);
  const { recoveryKeySaved, ...sent } = await bodyOf(request);
  const given = readEncryption(sent);
  if (typeof given === "string") return errorResponse("validation_failed", given, 400, requestId);
  const now = Date.now();
  const photos = () => o.s.count("photos_asset", { library_id: lib });
  const notEmpty = () => errorResponse("library_not_empty", "Only a library without photos can become encrypted: what is on your storage already would stay readable. Make a new library for them", 409, requestId);
  if (row) {
    // Another key would leave every photo that is there unreadable.
    if (row.key_id !== given.keyId || row.key_check !== given.keyCheck) return errorResponse("conflict", "This library is encrypted with another key, and its photos need that one", 409, requestId);
    // Asked again after an answer that never came: a photo may have been first after all.
    if ((await photos()) > 0 && (await takeBack(env, o.ctx, o.s, lib))) return notEmpty();
    await c.update("photos_library_encryption", { library_id: lib, key_id: given.keyId }, { kdf: JSON.stringify(given.kdf), wrapped_key: given.wrappedKey, updated_at: now });
    return successResponse(given, requestId);
  }
  // Not encrypted, or its key was set aside.
  if (!mayEncrypt(env)) return notOffered(requestId);
  if ((await photos()) > 0) return notEmpty();
  const ai = await c.first<{ ai_optin: string }>("photos_library", { id: lib }, { columns: ["ai_optin"] });
  if (parseAiOptin(ai?.ai_optin).optedIn) return errorResponse("conflict", "AI is on for this library, and could not read encrypted photos; turn it off first", 409, requestId);
  if ((await c.count("immich_server_library", { library_id: lib })) > 0) return errorResponse("encrypted", "This library is on an Immich server, which could not show encrypted photos", 409, requestId);
  if (recoveryKeySaved !== true) return notSaved(requestId);
  // A key that was set aside makes way. One that is in use never does: of two devices that do this at once, one is refused.
  const anew = { key_id: given.keyId, key_check: given.keyCheck, kdf: JSON.stringify(given.kdf), wrapped_key: given.wrappedKey, created_by: actorId, created_at: now, updated_at: now, withdrawn_at: null };
  if ((await c.update("photos_library_encryption", { library_id: lib, withdrawn_at: { not: null } }, anew)) === 0) {
    try {
      await encryptionStatement(env, o.ctx, lib, given, actorId, now).run();
    } catch (err) {
      if (/UNIQUE/i.test(String(err))) return errorResponse("conflict", "This library was encrypted at the same moment from somewhere else; look at it again", 409, requestId);
      throw err;
    }
  }
  // A photo that was on its way got in before this was written, or finds it written (store-asset.ts).
  if ((await photos()) > 0 && (await takeBack(env, o.ctx, o.s, lib))) return notEmpty();
  await o.s.atomically([access(o.s, actorId, "library", lib, "upsert", now)]);
  return successResponse(given, requestId, 201);
}

/**
 * The library did not become encrypted after all. False when it did: an encrypted
 * photo is there, and needs the key that is kept here. So the key is never
 * deleted, only set aside: after a stop between the two steps it is still there,
 * and the sweep below looks again. An upload that comes between them looks for
 * the key once its photo is written, and is refused when it is not in use
 * (store-asset.ts).
 */
async function takeBack(env: Env, ctx: TenantContext, s: IndexScope, libraryId: string): Promise<boolean> {
  const c = controlScope(env, ctx);
  const sealed = () => s.count("photos_asset_encryption", { library_id: libraryId });
  if ((await sealed()) > 0) return false;
  await c.update("photos_library_encryption", { library_id: libraryId, withdrawn_at: null }, { withdrawn_at: Date.now() });
  if ((await sealed()) === 0) return true;
  await c.update("photos_library_encryption", { library_id: libraryId }, { withdrawn_at: null });
  return false;
}

const DAY = 24 * 60 * 60_000;
/** A library is empty when it becomes encrypted, so a plain photo in it is from about that time. Later, what its owner took out of the trash again is let be. */
const LOOK_FOR = 7 * DAY;

/**
 * Once a day: libraries that are encrypted and have photos that are not, because
 * both were under way at one time and one of them was cut off. Whoever added
 * such a photo may have been told that it is stored, so it is never deleted here:
 *   - with no encrypted photo beside it, the library did not become encrypted
 *   - otherwise it goes to the trash, where its owner finds it for 30 days
 */
export async function sweepUnencrypted(env: Env, now = Date.now()): Promise<{ withdrawn: number; trashed: number }> {
  const done = { withdrawn: 0, trashed: 0 };
  for (const tenantId of await listTenantIds(env)) {
    const ctx = await contextForTenant(env, tenantId, "cron:encryption");
    if (!ctx) continue;
    const c = controlScope(env, ctx);
    const libs = await c.select<{ library_id: string; created_at: number; withdrawn_at: number | null }>("photos_library_encryption", {}, { columns: ["library_id", "created_at", "withdrawn_at"] });
    const s = indexScope(env, ctx);
    const requestId = `plain_${tenantId}`;
    for (const { library_id: lib, created_at, withdrawn_at } of libs) {
      if (withdrawn_at !== null) {
        if ((await s.count("photos_asset_encryption", { library_id: lib })) === 0) continue;
        await c.update("photos_library_encryption", { library_id: lib }, { withdrawn_at: null });
      } else if (created_at < now - LOOK_FOR) continue;
      const plain = await plainAssets<AssetRow>(env, ctx, lib, 500);
      if (plain.length === 0) continue;
      if (await takeBack(env, ctx, s, lib)) {
        done.withdrawn++;
        await emit(env, ctx, "photos.library.encryption_withdrawn", { kind: "photos_library", id: lib }, { libraryId: lib, photos: plain.length }, requestId);
      } else done.trashed += (await move({ env, ctx, s, requestId }, plain.filter((r) => r.trashed_at === null), true, "not_encrypted")).length;
    }
  }
  return done;
}

const MAGIC = "PXENC001";
const PARTS = { original: 1, thumbnail: 2, preview: 3 } as const;
const [HEADER, SEGMENT, STREAM_HEADER, TAG] = [40, 1024 * 1024, 40, 16];
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** How large a file of so many bytes is once it is encrypted (photo-encryption.ts in the SDK). */
export function encryptedSize(plain: number): number {
  const first = SEGMENT - STREAM_HEADER - TAG;
  return HEADER + STREAM_HEADER + plain + TAG * (plain <= first ? 1 : 1 + Math.ceil((plain - first) / (SEGMENT - TAG)));
}
/** Is this a file encrypted as our clients do it, and which? Without the key no more can be said of it. */
function isEncrypted(b: Uint8Array, want: { part: keyof typeof PARTS; keyId: string; fileId: string }): boolean {
  return b.byteLength >= HEADER + STREAM_HEADER + TAG && new TextDecoder().decode(b.subarray(0, 8)) === MAGIC && b[8] === PARTS[want.part] && b[HEADER] === STREAM_HEADER && hex(b.subarray(16, 32)) === want.fileId && hex(b.subarray(32, 40)) === want.keyId;
}

/** The header of an encrypted upload, checked against the library and the file it came with. */
export function readEncryptedUpload(header: string | null, bytes: Uint8Array, keyId: string): EncryptedUpload | string {
  if (header === null) return "This library takes only files that were encrypted with its key";
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))) as Record<string, unknown>;
  } catch {
    return "x-pixelroll-encryption: JSON in base64url";
  }
  const size = (x: unknown) => x === undefined || (Number.isSafeInteger(x) && (x as number) >= 0);
  if (v.keyId !== keyId) return "That is not this library's key";
  if (typeof v.fileId !== "string" || !HEX32.test(v.fileId)) return "fileId: 32 hex digits";
  if (typeof v.duplicateTag !== "string" || !HEX40.test(v.duplicateTag)) return "duplicateTag: 40 hex digits";
  if (v.kind !== "image" && v.kind !== "video" && v.kind !== "raw") return "kind: image, video or raw";
  if (!Number.isSafeInteger(v.plainBytes) || !size(v.plainBytes) || !size(v.width) || !size(v.height) || !size(v.durationMs)) return "plainBytes, width, height and durationMs are whole numbers";
  if (v.metadata !== undefined) {
    const sealed = bytesOf(v.metadata);
    if (!sealed || new TextDecoder().decode(sealed.subarray(0, 8)) !== MAGIC || sealed[8] !== 4) return "metadata: encrypted, in base64";
  }
  if (!isEncrypted(bytes, { part: "original", keyId, fileId: v.fileId }) || bytes.byteLength !== encryptedSize(v.plainBytes as number)) return "This file is not encrypted, or not with this library's key";
  return v as unknown as EncryptedUpload;
}

/** A thumbnail or a preview, made and encrypted by the app: the server cannot make one. */
export async function handleEncryptedStill(request: Request, env: Env, org: string, assetId: string, part: "thumbnail" | "preview", actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const { s } = o;
  const [row] = await editableAssets<AssetRow>(env, o.ctx, o.viewer, [assetId]);
  if (!row) return errorResponse("asset_not_found", "No such asset", 404, requestId);
  const e = await s.first<{ key_id: string; file_id: string }>("photos_asset_encryption", { asset_id: assetId });
  if (!e) return errorResponse("conflict", "This photo is not encrypted; PixelRoll makes its thumbnails", 409, requestId);
  const q = new URL(request.url).searchParams;
  const [width, height] = [Number(q.get("width")), Number(q.get("height"))];
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 10_000)) return errorResponse("validation_failed", "width and height: of the picture, in pixels", 400, requestId);
  const bytes = await readUpload(request, requestId);
  if (bytes instanceof Response) return bytes;
  if (bytes.byteLength > MAX_STILL) return errorResponse("payload_too_large", "A thumbnail or preview has up to 5 MB", 413, requestId);
  if (!isEncrypted(bytes, { part, keyId: e.key_id, fileId: e.file_id })) return errorResponse("encryption_required", "This file is not encrypted, or belongs to another photo", 400, requestId);
  const p = { tenantId: o.ctx.tenantId, assetId };
  const { replicas, shards } = (await sourcesOf(s, [assetId])).get(assetId)!;
  const beside = [...new Set((replicas.length ? replicas : (shards?.pieces.slice(0, 2) ?? [])).map((r) => r.connectionId))];
  if (beside.length === 0) return errorResponse("lost", "No copy of this photo is left", 409, requestId);
  const kind = part === "thumbnail" ? "thumb" : "preview";
  try {
    const files = await writeMade(env, p, beside, [{ kind, mime: ENCRYPTED_TYPE, width, height, bytes }], requestId);
    const now = Date.now();
    await s.atomically([
      ...(await derivativeRows(s, assetId, [kind], files, now)),
      ...(kind === "thumb" ? [s.updateStatement("photos_asset_media", { asset_id: assetId }, { still: "ready", reason: null })] : []),
      change(s, "asset", assetId, "upsert", now, row.library_id),
    ]);
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, "Storage did not take the file", err.status, requestId);
    throw err;
  }
  return successResponse({ id: assetId, part }, requestId, 201);
}

/** POST …/photos/libraries {name, encryption?}: another library of one's own. */
export const LIBRARIES_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries$/;
const MAX_LIBRARIES = 20;
export async function createLibrary(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<{ id: string; ctx: TenantContext } | Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  // A request about some libraries only, as an Immich server's are, makes no other.
  if (o.viewer.scope) return errorResponse("library_forbidden", "This request is about some libraries only", 403, requestId);
  const b = await bodyOf(request);
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name || name.length > 200) return errorResponse("validation_failed", "name: 1 to 200 characters", 400, requestId);
  const encryption = b.encryption === undefined || b.encryption === null ? null : readEncryption(b.encryption);
  if (typeof encryption === "string") return errorResponse("validation_failed", `encryption.${encryption}`, 400, requestId);
  if (encryption && !mayEncrypt(env)) return notOffered(requestId);
  if (encryption && b.recoveryKeySaved !== true) return notSaved(requestId);
  if ([...o.viewer.libraries.values()].filter((r) => r === "owner").length >= MAX_LIBRARIES) return errorResponse("quota_exceeded", `A person has up to ${MAX_LIBRARIES} libraries`, 409, requestId);
  const now = Date.now();
  const id = newId("lib", now);
  const c = controlScope(env, o.ctx);
  await c.atomically([
    c.insertStatement("photos_library", { id, name, created_at: now }),
    c.insertStatement("photos_library_member", { library_id: id, user_id: actorId, role: "owner" }),
    ...(encryption ? [encryptionStatement(env, o.ctx, id, encryption, actorId, now)] : []),
  ]);
  await o.s.atomically([access(o.s, actorId, "library", id, "upsert", now)]);
  return { id, ctx: o.ctx };
}

import type { PhotoUpload, StartedUpload, UploadLinks, UploadState } from "@saas/contracts/photos";
import { contextForTenant, controlScope, encryptedOf, idleUploads, indexScope, newId, viewerOf, type TenantContext } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import { requireMember } from "./access.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { bodyOf, inScope, iso, open, openLibrary, type Opened } from "./open.js";
import { folderPath } from "./folders.js";
import { originalKey } from "./original-key.js";
import { aboutOf, clipFor, HIDDEN, hiddenFile, isHidden, kindOf, recordAsset, sameFile, SEALED, type About, type NewAsset } from "./store-asset.js";
import { MAX_UPLOAD } from "./upload.js";
import { uploadContent, uploadSession, type SessionAnswer, type SessionStatus } from "./storage-client.js";

// Files too large for one request (large-uploads design §1, §2). This Worker
// knows whose upload it is and what it becomes; storage-hub moves and proves the
// bytes. An upload belongs to the person who started it, and to nobody else:
// for anyone else it is not there.
//
//   POST   …/photos/libraries/{lib}/uploads   what the file is; answers an upload, or the photo that is that file
//   GET    …/photos/uploads                   mine that are not finished
//   GET    …/photos/uploads/{ups}             how it stands
//   POST   …/photos/uploads/{ups}/links       {parts}: where to send the bytes, straight to the storage
//   PUT    …/photos/uploads/{ups}/content?offset=  bytes through here, for storage that needs our credential
//   POST   …/photos/uploads/{ups}:complete    {checksum}: every byte is there
//   DELETE …/photos/uploads/{ups}             give up, and leave nothing behind

const UPLOAD = "\\/v1\\/organizations\\/([^/]+)\\/photos\\/uploads";
const ONE = `${UPLOAD}\\/(ups_[0-9A-HJKMNP-TV-Z]{26})`;
export const UPLOADS_START_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/uploads$/;
export const UPLOADS_RE = new RegExp(`^${UPLOAD}$`);
export const UPLOAD_RE = new RegExp(`^${ONE}$`);
export const UPLOAD_LINKS_RE = new RegExp(`^${ONE}\\/links$`);
export const UPLOAD_CONTENT_RE = new RegExp(`^${ONE}\\/content$`);
export const UPLOAD_COMPLETE_RE = new RegExp(`^${ONE}:complete$`);

export const CRON_UPLOADS = "*/5 * * * *";
/** Who claimed an upload writes its photo within the first, or not at all; after the second another may take it over. A database call ends well within the time between. */
const RECORD_MS = 60_000;
const TAKE_OVER_MS = 120_000;
/** Each holds space on someone's storage. */
const OPEN_PER_PERSON = 50;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** What became of an upload is remembered this long. */
const KEEP_MS = 30 * DAY;
const SHA1_RE = /^[0-9a-f]{40}$/;

export interface UploadRow {
  id: string;
  user_id: string;
  library_id: string;
  asset_id: string;
  connection_id: string;
  size_bytes: number;
  checksum_sha1: string | null;
  about: string;
  wanted: number;
  state: UploadState;
  error: string | null;
  result_id: string | null;
  expires_at: number;
  created_at: number;
  updated_at: number;
}

export type KeptAbout = About & { liveVideoId: string | null; /** What its policy asks of the keeper besides copies. */ keeper?: Pick<NewAsset, "lock" | "shards"> };
const aboutIn = (row: UploadRow): KeptAbout => JSON.parse(row.about) as KeptAbout;

async function view(o: Pick<Opened, "s" | "viewer">, row: UploadRow, at: SessionStatus | null): Promise<PhotoUpload> {
  const found = row.state === "done" && row.result_id ? await o.s.first<AssetRow>("photos_asset", { id: row.result_id }) : null;
  // The other person's photo that this one was a second of can have been locked since.
  const done = found && !isHidden(found, row.user_id) ? found : null;
  return {
    id: row.id, libraryId: row.library_id, filename: aboutIn(row).name, state: row.state, sizeBytes: row.size_bytes, checksum: row.checksum_sha1,
    partBytes: at?.partBytes ?? 0, receivedBytes: at?.receivedBytes ?? (row.state === "done" ? row.size_bytes : 0), parts: at?.parts ?? null, direct: at?.direct ?? false, sendBytes: at?.sendBytes ?? 0,
    createdAt: iso(row.created_at), expiresAt: iso(row.expires_at), error: row.error ? (JSON.parse(row.error) as PhotoUpload["error"]) : null,
    asset: done ? (await assetViews(o.s, [done], o.viewer))[0]! : null, duplicate: row.state === "done" && row.result_id !== row.asset_id,
  };
}

/** The upload, for the person whose it is, while they may still add to its library; `anyway` to give it up. */
export async function openUpload(env: Env, org: string, id: string, actorId: string, requestId: string, anyway = false): Promise<{ o: Opened; row: UploadRow } | Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const row = await controlScope(env, o.ctx).first<UploadRow>("photos_upload", { id, user_id: actorId });
  if (!row || !inScope(o, row.library_id)) return errorResponse("upload_not_found", "No such upload", 404, requestId);
  if (!anyway && !mayAdd(o, row)) return errorResponse("library_forbidden", "You can no longer add to this library", 403, requestId);
  return { o, row };
}

const mayAdd = (o: Opened, row: UploadRow): boolean => ["owner", "editor"].includes(o.viewer.libraries.get(row.library_id) ?? "");

const refusal = (a: Extract<SessionAnswer<unknown>, { ok: false }>, requestId: string) => errorResponse(a.code, a.message, a.status, requestId, a.details);

/** What the client says about its file, in the words an upload's headers have. */
function describe(b: Record<string, unknown>, requestId: string): { about: KeptAbout; sizeBytes: number; checksum: string | null } | Response {
  const invalid = (message: string) => errorResponse("validation_failed", message, 400, requestId);
  const text = (v: unknown, most: number) => v === undefined || v === null || (typeof v === "string" && v.length <= most);
  if (typeof b.filename !== "string" || !b.filename || b.filename.length > 1024) return invalid("filename: the file's name");
  if (!Number.isSafeInteger(b.sizeBytes) || (b.sizeBytes as number) < 1) return invalid("sizeBytes: how many bytes the file has");
  if (b.checksum !== undefined && b.checksum !== null && !(typeof b.checksum === "string" && SHA1_RE.test(b.checksum.toLowerCase()))) return invalid("checksum: the file's SHA-1, in hex");
  if (![b.type, b.takenAt, b.folder, b.deviceId, b.deviceAssetId, b.liveVideoId].every((v) => text(v, 1024))) return invalid("type, takenAt, folder, deviceId, deviceAssetId and liveVideoId are text");
  const h = new Headers({ "content-type": "application/octet-stream" });
  const say = (name: string, v: unknown) => typeof v === "string" && v && h.set(name, encodeURIComponent(v));
  if (typeof b.type === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(b.type)) h.set("content-type", b.type);
  say("x-pixelroll-filename", b.filename);
  if (b.favourite === true) h.set("x-pixelroll-favourite", "true");
  const about = aboutOf(h, requestId, Date.now());
  if (about instanceof Response) return about;
  const taken = Date.parse(typeof b.takenAt === "string" ? b.takenAt : "");
  return {
    // Straight from the body where a header would only be in the way.
    about: { ...about, ...(Number.isFinite(taken) ? { takenAt: taken } : {}), folder: folderPath((b.folder as string | undefined) ?? null), deviceId: (b.deviceId as string | undefined)?.slice(0, 128) || null, deviceAssetId: (b.deviceAssetId as string | undefined)?.slice(0, 256) || null, liveVideoId: (b.liveVideoId as string | undefined) || null },
    sizeBytes: b.sizeBytes as number,
    checksum: typeof b.checksum === "string" ? b.checksum.toLowerCase() : null,
  };
}

const ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

export async function handleStart(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId, "write");
  if (o instanceof Response) return o;
  const file = describe(await bodyOf(request), requestId);
  if (file instanceof Response) return file;
  const origin = request.headers.get("origin");
  const started = await startUpload(env, o, lib, file, origin && ORIGIN_RE.test(origin) ? origin : null);
  return started instanceof Response ? started : successResponse(started.answer, requestId, started.isNew ? 201 : 200);
}

/**
 * Starts an upload for a person who may add to the library, or finds the one that
 * was cut off. With a `source`, storage-hub fetches the file from there and no
 * client sends anything; the cron records the photo.
 */
export async function startUpload(env: Env, o: Opened, lib: string, file: { about: KeptAbout; sizeBytes: number; checksum: string | null }, origin: string | null, source?: { connectionId: string; ref: string }, background = false): Promise<{ answer: StartedUpload; isNew: boolean } | Response> {
  const { ctx, s, requestId } = o;
  const c = controlScope(env, ctx);
  const hub = env.STORAGE_HUB_WORKER;
  if (!hub) return errorResponse("internal_error", "Storage service unavailable", 503, requestId);
  const { about, sizeBytes, checksum } = file;
  // Its files come encrypted, and a file that comes in parts is not looked into until it is whole.
  if ((await encryptedOf(env, ctx, [lib])).size > 0) return errorResponse(SEALED.code, "An encrypted library takes files of up to 95 MB, encrypted with its key and sent in one request", 409, requestId);
  if (checksum) {
    const known = await sameFile(s, lib, checksum, ctx.actorId);
    if (known === "hidden") return hiddenFile(requestId);
    if (known) return { answer: { duplicate: true, asset: known.asset }, isNew: false };
    // The same person, the same file: an upload that was cut off goes on.
    for (const row of await c.select<UploadRow>("photos_upload", { user_id: ctx.actorId, library_id: lib, checksum_sha1: checksum, size_bytes: sizeBytes, state: { in: ["open", "checking"] } }, { orderBy: [["created_at", "desc"]], limit: 5 })) {
      const now = await bring(env, o, row);
      if (now.row.state === "done") {
        const { asset } = await view(o, now.row, null);
        if (asset) return { answer: { duplicate: true, asset }, isNew: false };
      }
      if (now.row.state === "open" || now.row.state === "checking") return { answer: { duplicate: false, upload: await view(o, now.row, now.at) }, isNew: false };
    }
  }
  const clip = await clipFor(s, about.liveVideoId, about.mime, lib, ctx.actorId, requestId);
  if (clip instanceof Response) return clip;
  if (!source && (await c.count("photos_upload", { user_id: ctx.actorId, state: "open" })) >= OPEN_PER_PERSON) {
    return errorResponse("too_many_uploads", `You have ${OPEN_PER_PERSON} uploads that are not finished; finish or cancel one`, 409, requestId, { limit: OPEN_PER_PERSON });
  }
  const now = Date.now();
  const id = newId("ups", now);
  const assetId = newId("ast", now);
  const made = await uploadSession<SessionStatus & { connectionId: string; wanted: number; lock?: true; shards?: true }>(hub, ctx.tenantId, id, "open", requestId, {
    assetId, key: originalKey(assetId, about.takenAt, about.mime), sizeBytes, contentType: about.mime,
    facts: { libraryId: lib, kind: kindOf(about.mime), mime: about.mime, ownerId: ctx.actorId, takenAt: about.takenAt, favourite: about.favourite },
    ...(origin ? { origin } : {}), ...(source ? { source } : {}), ...(background ? { background } : {}),
  });
  if (!made.ok) return refusal(made, requestId);
  const { lock, shards } = made.data;
  const row: UploadRow = {
    id, user_id: ctx.actorId, library_id: lib, asset_id: assetId, connection_id: made.data.connectionId, size_bytes: sizeBytes, checksum_sha1: checksum, about: JSON.stringify({ ...about, ...(lock || shards ? { keeper: { ...(lock ? { lock } : {}), ...(shards ? { shards } : {}) } } : {}) } satisfies KeptAbout),
    wanted: made.data.wanted, state: source ? "checking" : "open", error: null, result_id: null, expires_at: made.data.expiresAt, created_at: now, updated_at: now,
  };
  try {
    await c.insert("photos_upload", { ...row });
  } catch (err) {
    await uploadSession(hub, ctx.tenantId, id, "DELETE", requestId).catch(() => undefined);
    throw err;
  }
  return { answer: { duplicate: false, upload: await view(o, row, made.data) }, isNew: true };
}

export async function handleUploads(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const rows = await controlScope(env, o.ctx).select<UploadRow>("photos_upload", { user_id: actorId, state: { in: ["open", "checking"] } }, { orderBy: [["created_at", "desc"]], limit: OPEN_PER_PERSON });
  const out: PhotoUpload[] = [];
  for (const row of rows) {
    if (!inScope(o, row.library_id)) continue;
    const now = await bring(env, o, row);
    if (now.row.state === "open" || now.row.state === "checking") out.push(await view(o, now.row, now.at));
  }
  return successResponse(out, requestId);
}

export async function handleUpload(request: Request, env: Env, org: string, id: string, actorId: string, requestId: string): Promise<Response> {
  const u = await openUpload(env, org, id, actorId, requestId, request.method === "DELETE");
  if (u instanceof Response) return u;
  const { o, row } = u;
  if (request.method === "GET") {
    const now = await bring(env, o, row);
    return successResponse(await view(o, now.row, now.at), requestId);
  }
  return cancelUpload(env, o, row);
}

/** Gives an upload up. One that has become a photo stays one. */
export async function cancelUpload(env: Env, o: Opened, row: UploadRow): Promise<Response> {
  const c = controlScope(env, o.ctx);
  const at = Date.now();
  // The row decides: an upload is cancelled or claimed for its photo (`bring`),
  // never both, so no photo is recorded while its file goes.
  await c.update("photos_upload", { id: row.id, state: { in: ["open", "checking"] }, result_id: null }, { state: "cancelled", updated_at: at });
  const now = await c.first<UploadRow>("photos_upload", { id: row.id });
  if (now?.state === "done" || now?.state === "checking") return errorResponse("upload_complete", "This upload is finished; delete the photo instead", 409, o.requestId);
  const dropped = await uploadSession(env.STORAGE_HUB_WORKER!, o.ctx.tenantId, row.id, "DELETE", o.requestId);
  if (!dropped.ok) return refusal(dropped, o.requestId);
  return successResponse({ id: row.id, cancelled: true }, o.requestId);
}

export async function handleUploadLinks(request: Request, env: Env, org: string, id: string, actorId: string, requestId: string): Promise<Response> {
  const u = await openUpload(env, org, id, actorId, requestId);
  if (u instanceof Response) return u;
  const { parts = [] } = await bodyOf(request);
  const links = await uploadSession<UploadLinks>(env.STORAGE_HUB_WORKER!, u.o.ctx.tenantId, id, "links", requestId, { parts });
  if (!links.ok) return refusal(links, requestId);
  await controlScope(env, u.o.ctx).update("photos_upload", { id, state: "open" }, { updated_at: Date.now() });
  const res = successResponse(links.data, requestId);
  // Each address is as good as a password for its one file.
  res.headers.set("cache-control", "no-store");
  return res;
}

export async function handleUploadContent(request: Request, env: Env, org: string, id: string, actorId: string, requestId: string): Promise<Response> {
  const u = await openUpload(env, org, id, actorId, requestId);
  if (u instanceof Response) return u;
  const offset = new URL(request.url).searchParams.get("offset") ?? "";
  if (!/^\d{1,15}$/.test(offset)) return errorResponse("validation_failed", "offset: how many bytes of the file come before these", 400, requestId);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD) return errorResponse("payload_too_large", "Send `sendBytes` at a time", 413, requestId);
  const got = await uploadContent(env.STORAGE_HUB_WORKER!, u.o.ctx.tenantId, id, Number(offset), "skip", request.body, requestId);
  if (!got.ok) return refusal(got, requestId);
  await controlScope(env, u.o.ctx).update("photos_upload", { id, state: "open" }, { updated_at: Date.now() });
  return successResponse(await view(u.o, u.row, got.data), requestId);
}

export async function handleUploadComplete(request: Request, env: Env, org: string, id: string, actorId: string, requestId: string): Promise<Response> {
  const u = await openUpload(env, org, id, actorId, requestId);
  if (u instanceof Response) return u;
  const { checksum } = await bodyOf(request);
  if (checksum !== undefined && !(typeof checksum === "string" && SHA1_RE.test(checksum.toLowerCase()))) return errorResponse("validation_failed", "checksum: the file's SHA-1, in hex", 400, requestId);
  const said = typeof checksum === "string" ? checksum.toLowerCase() : null;
  if (said && u.row.checksum_sha1 && said !== u.row.checksum_sha1) return errorResponse("checksum_mismatch", "This upload was started for another file", 409, requestId);
  if (!said && !u.row.checksum_sha1) return errorResponse("validation_failed", "checksum: the file's SHA-1, in hex", 400, requestId);
  const now = await complete(env, u.o, { ...u.row, checksum_sha1: said ?? u.row.checksum_sha1 });
  if (now instanceof Response) return now;
  if (now.row.state === "failed") {
    const { code, message } = JSON.parse(now.row.error!) as { code: string; message: string };
    return errorResponse(code, message, 422, requestId);
  }
  return successResponse(await view(u.o, now.row, now.at), requestId, now.row.state === "checking" ? 202 : 200);
}

export interface Now {
  row: UploadRow;
  at: SessionStatus | null;
}

/** Every byte is there: has the file proven, and records its photo if that is quick. */
export async function complete(env: Env, o: Opened, row: UploadRow): Promise<Now | Response> {
  if (row.state === "open") {
    const c = controlScope(env, o.ctx);
    const done = await uploadSession(env.STORAGE_HUB_WORKER!, o.ctx.tenantId, row.id, "complete", o.requestId, { sha1: row.checksum_sha1 });
    if (!done.ok && done.code !== "upload_not_found") return refusal(done, o.requestId);
    await c.update("photos_upload", { id: row.id, state: "open" }, { state: "checking", checksum_sha1: row.checksum_sha1, updated_at: Date.now() });
    return bring(env, o, { ...row, state: "checking" }, done.ok ? done.data : undefined);
  }
  return bring(env, o, row);
}

/**
 * Brings an upload's row in step with its session, and makes the photo of one
 * that is proven. May run twice, or at the same time in two places.
 */
export async function bring(env: Env, o: Opened, row: UploadRow, known?: SessionStatus, quiet = false): Promise<Now> {
  if (row.state !== "open" && row.state !== "checking") return { row, at: null };
  const { ctx, s, requestId } = o;
  const c = controlScope(env, ctx);
  const hub = env.STORAGE_HUB_WORKER!;
  const end = async (state: UploadState, patch: { error?: { code: string; message: string }; result_id?: string }): Promise<Now> => {
    const change = { state, updated_at: Date.now(), ...(patch.error ? { error: JSON.stringify(patch.error) } : {}), ...(patch.result_id ? { result_id: patch.result_id } : {}) };
    await c.update("photos_upload", { id: row.id, state: { in: ["open", "checking"] } }, change);
    return { row: (await c.first<UploadRow>("photos_upload", { id: row.id })) ?? { ...row, ...change }, at: null };
  };
  const drop = () => uploadSession(hub, ctx.tenantId, row.id, "DELETE", requestId);
  if (!mayAdd(o, row)) {
    // Asked through an Immich server that does not have this library: that says nothing of what the person may do.
    if (env.LIBRARY_SCOPE) return { row, at: null };
    // Put out of the library since: what is not theirs to add is not added. The
    // row decides, as for `cancelUpload`: one that is being recorded at this
    // moment is left alone, unless whoever was recording it is long gone.
    const patch = { state: "failed", error: JSON.stringify({ code: "library_forbidden", message: "You can no longer add to this library" }), updated_at: Date.now() };
    const open = { id: row.id, state: { in: ["open", "checking"] } };
    let ended = await c.update("photos_upload", { ...open, result_id: null }, patch);
    if (!ended && row.result_id && row.updated_at < Date.now() - TAKE_OVER_MS && !(await s.first("photos_asset", { id: row.asset_id }, { columns: ["id"] }))) ended = await c.update("photos_upload", open, { ...patch, result_id: null });
    if (ended) await drop();
    return { row: (await c.first<UploadRow>("photos_upload", { id: row.id })) ?? row, at: null };
  }
  const got: SessionAnswer<SessionStatus> = known ? { ok: true, data: known } : await uploadSession(hub, ctx.tenantId, row.id, quiet ? "quiet" : "GET", requestId);
  if (!got.ok) {
    // The storage is not answering now; that says nothing about the upload.
    if (got.code !== "upload_not_found") return { row, at: null };
    // Forgotten because its photo is recorded; only the row missed it.
    if (await s.first("photos_asset", { id: row.asset_id }, { columns: ["id"] })) return end("done", { result_id: row.asset_id });
    return end("failed", { error: { code: "upload_lost", message: "This upload is no longer there; start it again" } });
  }
  const at = got.data;
  if (at.phase === "failed") return end("failed", { error: at.error ?? { code: "upload_failed", message: "The upload failed" } });
  if (at.phase !== "stored" || !at.file) return { row, at };

  // Claimed, or cancelled a moment ago and its file on the way out.
  const claimed = Date.now();
  if ((await c.update("photos_upload", { id: row.id, state: { in: ["open", "checking"] } }, { state: "checking", result_id: row.asset_id, updated_at: claimed })) === 0) {
    return { row: (await c.first<UploadRow>("photos_upload", { id: row.id })) ?? row, at: null };
  }
  const { liveVideoId, keeper, ...about } = aboutIn(row);
  const clip = await clipFor(s, liveVideoId, about.mime, row.library_id, row.user_id, requestId);
  const { file } = at;
  const made = await recordAsset(env, ctx, s, {
    id: row.asset_id, libraryId: row.library_id, ownerId: row.user_id, about, sha1: file.sha1, sha256: file.sha256, sizeBytes: file.sizeBytes, wanted: row.wanted, ...keeper, until: claimed + RECORD_MS,
    copies: [{ connectionId: row.connection_id, path: file.path, providerChecksum: file.providerChecksum, checksumKind: file.checksumKind, sizeBytes: file.sizeBytes }],
    // The video may have gone meanwhile; the photo is worth keeping without it.
    clip: clip instanceof Response ? null : clip,
  }, requestId);
  if (typeof made === "string") {
    const failed = await end("failed", { error: made === "hidden" ? HIDDEN : SEALED });
    await drop();
    return failed;
  }
  // The row first: a session that has been dropped says that the upload failed.
  const done = await end("done", { result_id: made.asset.id });
  // Someone else's upload of the same file came first: this copy is not needed.
  if (made.asset.id !== row.asset_id) await drop();
  else await uploadSession(hub, ctx.tenantId, row.id, "forget", requestId);
  return done;
}

/** For uploads whose client went away: proves and records what is complete, and closes what has ended. */
export async function sweepUploads(env: Env, now = Date.now()): Promise<number> {
  if (!env.DB_CONTROL || !env.STORAGE_HUB_WORKER) return 0;
  const idle = [...(await idleUploads(env, "checking", now - MINUTE, 50)), ...(await idleUploads(env, "open", now - 60 * MINUTE, 50))];
  let ended = 0;
  for (const { id, tenantId } of idle) {
    try {
      const all = await contextForTenant(env, tenantId, "cron:uploads");
      const row = all && (await controlScope(env, all).first<UploadRow>("photos_upload", { id }));
      const ctx: TenantContext | null = row ? await contextForTenant(env, tenantId, row.user_id) : null;
      if (!row || !ctx) continue;
      const c = controlScope(env, ctx);
      const requestId = `uploads_${id}`;
      const viewer = await viewerOf(env, ctx);
      // A request is let in by membership of the workspace first; here nobody has asked.
      const out = await requireMember(env.MEMBERSHIP_WORKER, { id: row.user_id, type: row.user_id.startsWith("usr_") ? "user" : "service_principal" }, ctx.orgId, requestId);
      if (out && out.status !== 404) continue;
      const o: Opened = { env, ctx, s: indexScope(env, ctx), viewer: out ? { ...viewer, libraries: new Map() } : viewer, requestId };
      // To the back of the line, so that one that cannot go on does not hold up the rest.
      await c.update("photos_upload", { id }, { updated_at: now });
      let step = await bring(env, o, row);
      if (step.row.state === "open" && step.at?.receivedBytes === row.size_bytes && row.checksum_sha1) {
        const done = await complete(env, o, row);
        if (!(done instanceof Response)) step = done;
      }
      if (step.row.state !== "open" && step.row.state !== "checking") ended++;
      await c.delete("photos_upload", { state: { in: ["done", "failed", "cancelled"] }, updated_at: { lt: now - KEEP_MS } });
    } catch (err) {
      console.warn(JSON.stringify({ level: "warn", msg: "photos.upload_sweep_failed", upload: id, error: err instanceof Error ? err.name : "unknown" }));
    }
  }
  return ended;
}

import type { ImportCounts, ImportItem, ImportItemState, ImportKind, ImportSourceManifest, PhotoImport } from "@saas/contracts/photos-imports";
import { controlScope, encryptedOf, importCounts, newId } from "@saas/photos-db";
import { orgRole } from "../access.js";
import { AiCustodyError, eraseImportKey, googlePhotosAvailable, mintGoogleSignIn, startGoogleSignIn, storeImportKey } from "../ai/custody.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse } from "../http.js";
import { bodyOf, inScope, iso, open, openLibrary, pageResponse, type Opened } from "../open.js";
import { folderName } from "../storage-names.js";
import { startImport } from "./engine.js";
import { bring as uploadInStep, cancelUpload, type UploadRow } from "../uploads.js";
import type { FolderSource } from "./folder.js";
import type { ImmichSource } from "./immich.js";
import { immichAddress } from "./immich-client.js";
import { checkImmich, IMMICH, type Checked } from "./immich-server.js";
import { settle } from "./items.js";
import { SourceError, type Cursor, type ImportRow, type ItemRow, type Job } from "./job.js";
import { forgetKey } from "./keys.js";
import { PICKER, type PickerSource } from "./picker.js";
import { PickerClient } from "./picker-client.js";

// Imports (import design §2; PXM-1).
//
//   GET  …/photos/imports/sources                what can be imported from, and what each asks for
//   POST …/photos/libraries/{lib}/imports:check  {kind: "immich", url, apiKey}: what is there
//   POST …/photos/libraries/{lib}/imports        {kind: "folder", connectionId, folder}
//                                                {kind: "takeout", connectionId, folder}
//                                                {kind: "immich", url, apiKey, sharedAlbums?}
//                                                {kind: "picker", credential}
//   POST …/photos/imports:connect                {returnTo}: where to sign in to Google first
//   GET  …/photos/imports                        mine, newest first
//   GET  …/photos/imports/{imp}
//   GET  …/photos/imports/{imp}/items            ?state=&cursor=: what became of each file
//   POST …/photos/imports/{imp}:cancel           what is added stays
//   POST …/photos/imports/{imp}:resume           {apiKey?}: goes on, and tries what failed again
//   POST …/photos/imports/{imp}:undo             what it added goes into the trash; files stay as they are
//
// An import is its starter's alone: it shows the names of files in their storage.
// A key is checked, handed to integrations-worker and never kept or shown here.

const ONE = "\\/v1\\/organizations\\/([^/]+)\\/photos\\/imports\\/(imp_[0-9A-HJKMNP-TV-Z]{26})";
export const LIBRARY_IMPORTS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/imports$/;
export const LIBRARY_CHECK_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/imports:check$/;
export const IMPORT_SOURCES_RE = /^\/v1\/organizations\/([^/]+)\/photos\/imports\/sources$/;
export const IMPORT_CONNECT_RE = /^\/v1\/organizations\/([^/]+)\/photos\/imports:connect$/;
export const IMPORTS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/imports$/;
export const IMPORT_RE = new RegExp(`^${ONE}$`);
export const IMPORT_ITEMS_RE = new RegExp(`^${ONE}\\/items$`);
export const IMPORT_ACT_RE = new RegExp(`^${ONE}:(cancel|resume|undo)$`);

const CONNECTION_RE = /^con_[0-9A-HJKMNP-TV-Z]{26}$/;
const STATES: ImportItemState[] = ["pending", "added", "duplicate", "skipped", "failed", "undone"];
const PAGE = 100;
/** At one time, in a workspace. */
const RUNNING = 3;

const SOURCES: ImportSourceManifest[] = [
  {
    kind: "folder", displayName: "A folder on connected storage", fields: [], options: [], permissions: { required: [], optional: [] },
    notes: "Photos stay where they are and are shown from there. PixelRoll never moves, renames, changes or deletes them.",
  },
  IMMICH,
  {
    kind: "takeout", displayName: "Google Takeout", fields: [], options: [], permissions: { required: [], optional: [] },
    notes: "Ask Google for an export of Google Photos at takeout.google.com, as ZIP files, and put them in a folder on connected storage; Google can send them to Drive, Dropbox, OneDrive or Box itself. PixelRoll reads the photos out of them, with their albums, dates, places and descriptions, and leaves the ZIPs as they are.",
  },
  PICKER,
];

export async function importWire(o: Opened, r: ImportRow): Promise<PhotoImport> {
  const n = await importCounts(o.env, o.ctx, r.id);
  const counts: ImportCounts = {
    found: Object.values(n).reduce((a, b) => a + b, 0), waiting: n.pending ?? 0, added: n.added ?? 0, duplicate: n.duplicate ?? 0, skipped: n.skipped ?? 0, failed: n.failed ?? 0, undone: n.undone ?? 0,
    otherFiles: (JSON.parse(r.cursor) as Cursor).other ?? 0,
  };
  return {
    id: r.id, libraryId: r.library_id, kind: r.kind, source: sourceWire(r), state: r.state,
    phase: r.state === "running" && (r.phase === "find" || r.phase === "take" || r.phase === "sets") ? r.phase : null, counts, problem: r.problem,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), finishedAt: r.finished_at === null ? null : iso(r.finished_at),
  };
}

function sourceWire(r: ImportRow): PhotoImport["source"] {
  if (r.kind === "immich") {
    const { url, sharedAlbums } = JSON.parse(r.source) as ImmichSource;
    return { url, sharedAlbums };
  }
  if (r.kind === "picker") {
    const { account, pickerUrl } = JSON.parse(r.source) as PickerSource;
    const waits = r.state === "running" && r.phase === "find" && (JSON.parse(r.cursor) as { picked?: boolean }).picked !== true;
    // Google's window closes by itself when the person is done.
    return { ...(account ? { account } : {}), ...(waits ? { pickerUrl: `${pickerUrl.replace(/\/$/, "")}/autoclose` } : {}) };
  }
  const { connectionId, folder } = JSON.parse(r.source) as FolderSource;
  return { connectionId, folder: folder.replace(/\/$/, "") };
}

export async function handleImportSources(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const picker = await googlePhotosAvailable(env.INTEGRATIONS_WORKER, requestId);
  return successResponse(picker === null ? SOURCES : SOURCES.map((s) => (s.kind === "picker" ? { ...s, available: picker } : s)), requestId);
}

export async function handleImportConnect(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const { returnTo } = await bodyOf(request);
  if (typeof returnTo !== "string" || !/^\/(?!\/)[A-Za-z0-9/_\-?=&.]{0,500}$/.test(returnTo)) return errorResponse("validation_failed", "returnTo: a path in the console", 400, requestId);
  try {
    return successResponse(await startGoogleSignIn(env.INTEGRATIONS_WORKER, { orgId: o.ctx.orgId, actorId, returnTo }, requestId), requestId);
  } catch (err) {
    if (!(err instanceof AiCustodyError)) throw err;
    if (err.code === "provider_not_configured") return errorResponse(err.code, "Google Photos is not set up on this server", 409, requestId);
    return errorResponse("internal_error", "Google cannot be asked now; try again", 503, requestId);
  }
}

/** Opens a selection at Google for the person who signed in, and nobody else. */
async function pickerSource(o: Opened, b: Record<string, unknown>): Promise<{ source: PickerSource; ref: string } | Response> {
  const { env, ctx, requestId } = o;
  const ref = b.credential;
  const unknown = () => errorResponse("validation_failed", "credential: from signing in to Google a moment ago", 400, requestId);
  if (typeof ref !== "string" || !/^isc_[0-9a-f]{32}$/.test(ref)) return unknown();
  try {
    const signIn = await mintGoogleSignIn(env.INTEGRATIONS_WORKER, ctx.orgId, ref, requestId);
    if (!signIn || signIn.createdBy !== ctx.actorId) return unknown();
    if (await o.s.count("photos_import", { credential_ref: ref })) return errorResponse("credential_in_use", "This sign-in belongs to another import; sign in again", 409, requestId);
    const s = await new PickerClient(signIn.accessToken).create();
    return { ref, source: { session: s.id, pickerUrl: s.pickerUri, account: signIn.account, until: Date.now() + s.untilMs } };
  } catch (err) {
    if (err instanceof AiCustodyError) return err.code === "connection_tripped" ? errorResponse("source_refused", "Google does not take this sign-in any more; sign in again", 422, requestId) : errorResponse("source_unavailable", "Google did not answer; try again", 503, requestId);
    if (!(err instanceof SourceError)) throw err;
    return err.code === "unavailable" ? errorResponse("source_unavailable", "Google Photos did not answer; try again", 422, requestId) : errorResponse("source_refused", "Google Photos cannot be opened for this account. Has it been used there before?", 422, requestId);
  }
}

const KEY_RE = /^[\x21-\x7e]{8,512}$/;

/** Why an import from this server cannot be, in our words: what the server said could quote the key. */
function sourceRefusal(c: Extract<Checked, { ok: false }>, requestId: string): Response {
  const say = {
    source_unavailable: "The server did not answer. Is its address right, and can it be reached from the internet?",
    source_refused: "The server does not take this API key",
    source_unsupported: c.version ? `This server runs Immich ${c.version}; update it to version 2 or later` : "There is no Immich server at this address, or it sends visitors on to another one",
    source_permissions: `The key also needs these permissions: ${c.missing?.join(", ")}`,
  } as const;
  return errorResponse(c.code, say[c.code], 422, requestId, c.missing ? { missing: c.missing } : undefined);
}

/** The server a request names, asked who the key is for. */
async function immichOf(b: Record<string, unknown>, requestId: string): Promise<{ url: string; apiKey: string; checked: Extract<Checked, { ok: true }> } | Response> {
  const at = immichAddress(typeof b.url === "string" ? b.url.slice(0, 2000) : "");
  if (!at.ok) return errorResponse("validation_failed", `The server's address ${at.problem.replace(/^M/, "m")}`, 400, requestId);
  const apiKey = typeof b.apiKey === "string" ? b.apiKey.trim() : "";
  if (!KEY_RE.test(apiKey)) return errorResponse("validation_failed", "apiKey: a key made in Immich", 400, requestId);
  const checked = await checkImmich(at.url, apiKey);
  return checked.ok ? { url: at.url, apiKey, checked } : sourceRefusal(checked, requestId);
}

export async function handleImportCheck(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId, "write");
  if (o instanceof Response) return o;
  const encrypted = await refuseEncrypted(o, lib);
  if (encrypted) return encrypted;
  const b = await bodyOf(request);
  if (b.kind !== "immich") return errorResponse("validation_failed", "kind: immich", 400, requestId);
  const at = await immichOf(b, requestId);
  return at instanceof Response ? at : successResponse(at.checked.check, requestId);
}

/** An import reads files as they are, and an encrypted library takes only files encrypted in an app: nothing is read for it. */
async function refuseEncrypted(o: Opened, lib: string): Promise<Response | null> {
  return (await encryptedOf(o.env, o.ctx, [lib])).size ? errorResponse("encryption_required", "This library is encrypted: photos are added to it in an app, which encrypts them first. Import into another library", 409, o.requestId) : null;
}

/** Storage that new files can go to, or why there is none. */
async function needsStorage(o: Opened): Promise<Response | null> {
  const n = await controlScope(o.env, o.ctx).count("storage_connection", { state: "active", mode: { in: ["rw", "append"] } });
  return n ? null : errorResponse("no_writable_storage", "Add storage that PixelRoll may write to first", 409, o.requestId);
}

/** A folder on a connection, for someone who may browse it; or why not. */
async function folderSource(o: Opened, org: string, actor: { id: string; type: string }, b: Record<string, unknown>): Promise<FolderSource | Response> {
  const { requestId, env } = o;
  const role = await orgRole(env.MEMBERSHIP_WORKER, actor, org, requestId);
  if (role === "unknown") return errorResponse("internal_error", "Membership service unavailable", 503, requestId);
  if (role !== "owner" && role !== "admin") return errorResponse("forbidden", "Only an owner or admin of the workspace can use its storage's folders", 403, requestId);
  const all = b.folder === "" || b.folder === "/" || b.folder === undefined;
  const folder = all ? "" : folderName(b.folder);
  if (folder === null) return errorResponse("validation_failed", "folder: a folder's path on the connection, such as Pictures/2019", 400, requestId);
  if (typeof b.connectionId !== "string" || !CONNECTION_RE.test(b.connectionId)) return errorResponse("validation_failed", "connectionId: a storage connection", 400, requestId);
  const conns = await controlScope(env, o.ctx).select<{ id: string; state: string; mode: string }>("storage_connection", { state: { not: "removed" } }, { columns: ["id", "state", "mode"] });
  const c = conns.find((x) => x.id === b.connectionId);
  if (!c) return errorResponse("not_found", "No such connection", 404, requestId);
  if (c.state === "paused") return errorResponse("connection_paused", "This connection is paused; resume it first", 409, requestId);
  if (c.state === "draining") return errorResponse("connection_draining", "This connection is being emptied", 409, requestId);
  // Thumbnails have to go somewhere, and nothing is written to one that only reads.
  if (!conns.some((x) => x.state === "active" && (x.mode === "rw" || x.mode === "append"))) return errorResponse("no_writable_storage", "Add storage that PixelRoll may write to first: thumbnails are kept there", 409, requestId);
  return { connectionId: c.id, folder };
}

export async function handleNewImport(request: Request, env: Env, org: string, lib: string, actor: { id: string; type: string }, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actor.id, requestId, "write");
  if (o instanceof Response) return o;
  const refused = await refuseEncrypted(o, lib);
  if (refused) return refused;
  const b = await bodyOf(request);
  const kind = b.kind as ImportKind;
  let source: FolderSource | ImmichSource | PickerSource | Response;
  let apiKey: string | null = null;
  let signIn: string | null = null;
  if (kind === "folder" || kind === "takeout") source = await folderSource(o, org, actor, b);
  else if (kind === "immich") {
    if (b.sharedAlbums !== undefined && typeof b.sharedAlbums !== "boolean") return errorResponse("validation_failed", "sharedAlbums: true or false", 400, requestId);
    const at = (await needsStorage(o)) ?? (await immichOf(b, requestId));
    if (at instanceof Response) return at;
    apiKey = at.apiKey;
    source = { url: at.url, user: at.checked.user, sharedAlbums: b.sharedAlbums === true };
  } else if (kind === "picker") {
    const at = (await needsStorage(o)) ?? (await pickerSource(o, b));
    if (at instanceof Response) return at;
    ({ source, ref: signIn } = at);
  } else return errorResponse("validation_failed", "kind: folder, immich, takeout or picker", 400, requestId);
  if (source instanceof Response) return source;
  const running = await o.s.select<{ source: string; library_id: string; kind: string }>("photos_import", { state: { in: ["running", "undoing"] } }, { columns: ["source", "library_id", "kind"], limit: RUNNING });
  if (running.some((r) => r.library_id === lib && r.kind === kind && r.source === JSON.stringify(source))) return errorResponse("conflict", "This is being imported already", 409, requestId);
  if (running.length >= RUNNING) return errorResponse("limit_reached", `Up to ${RUNNING} imports run at one time; wait for one to end`, 409, requestId);
  const now = Date.now();
  const id = newId("imp", now);
  const ref = signIn ?? (apiKey && (await storeImportKey(env.INTEGRATIONS_WORKER, { orgId: o.ctx.orgId, actorId: actor.id, provider: kind, apiKey }, requestId)));
  try {
    await o.s.insert("photos_import", { id, library_id: lib, user_id: actor.id, kind, source: JSON.stringify(source), state: "running", phase: "find", credential_ref: ref, created_at: now, updated_at: now });
  } catch (err) {
    if (ref) await eraseImportKey(env.INTEGRATIONS_WORKER, o.ctx.orgId, ref, requestId);
    throw err;
  }
  return go(o, id, 201);
}

/** Starts a Workflow for the run the row names, and answers with the import. */
async function go(o: Opened, id: string, status = 200): Promise<Response> {
  const row = (await o.s.first<ImportRow>("photos_import", { id }))!;
  try {
    await startImport(o.env, { tenantId: o.ctx.tenantId, importId: id, run: row.run, leg: 1 });
  } catch {
    await o.s.update("photos_import", { id, run: row.run }, { state: "failed", problem: "internal_error", finished_at: Date.now() });
    return errorResponse("internal_error", "The import could not be started; try again", 503, o.requestId);
  }
  return successResponse(await importWire(o, row), o.requestId, status);
}

export async function handleImports(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const rows = await o.s.select<ImportRow>("photos_import", { user_id: actorId, ...(o.viewer.scope ? { library_id: { in: [...o.viewer.scope] } } : {}) }, { orderBy: [["created_at", "desc"]], limit: 50 });
  return successResponse(await Promise.all(rows.map((r) => importWire(o, r))), requestId);
}

async function mine(env: Env, org: string, id: string, actorId: string, requestId: string): Promise<{ o: Opened; row: ImportRow } | Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const row = await o.s.first<ImportRow>("photos_import", { id, user_id: actorId });
  return row && inScope(o, row.library_id) ? { o, row } : errorResponse("not_found", "No such import", 404, requestId);
}

export async function handleImport(env: Env, org: string, id: string, actorId: string, requestId: string): Promise<Response> {
  const m = await mine(env, org, id, actorId, requestId);
  return m instanceof Response ? m : successResponse(await importWire(m.o, m.row), requestId);
}

export async function handleImportItems(request: Request, env: Env, org: string, id: string, actorId: string, requestId: string): Promise<Response> {
  const m = await mine(env, org, id, actorId, requestId);
  if (m instanceof Response) return m;
  const q = new URL(request.url).searchParams;
  const state = q.get("state");
  if (state !== null && !STATES.includes(state as ImportItemState)) return errorResponse("validation_failed", `state: ${STATES.join(", ")}`, 400, requestId);
  let after: string | null = null;
  try {
    if (q.get("cursor")) after = decodeURIComponent(atob(q.get("cursor")!));
  } catch {
    return errorResponse("validation_failed", "cursor: from the page before", 400, requestId);
  }
  const rows = await m.o.s.select<ItemRow>("photos_import_item", { import_id: id, ...(state ? { state } : {}), ...(after === null ? {} : { ref: { gt: after } }) }, { columns: ["ref", "name", "size_bytes", "state", "reason", "asset_id"], orderBy: [["ref", "asc"]], limit: PAGE });
  const data = rows.map((r): ImportItem => ({ name: r.name, sizeBytes: r.size_bytes, state: r.state, reason: r.reason, assetId: r.asset_id }));
  return pageResponse(data, rows.length === PAGE ? btoa(encodeURIComponent(rows.at(-1)!.ref)) : null, requestId);
}

/** Ends the uploads of large files that were under way, so that none turns up as a photo later. */
async function endUploads(o: Opened, row: ImportRow): Promise<void> {
  const j: Job = { o, row, cursor: {} };
  for (const item of await o.s.select<ItemRow>("photos_import_item", { import_id: row.id, state: "pending", upload_id: { not: null } }, { limit: 50 })) {
    const upload = await controlScope(o.env, o.ctx).first<UploadRow>("photos_upload", { id: item.upload_id!, user_id: row.user_id });
    if (upload) await cancelUpload(o.env, o, upload);
    const now = upload && (await uploadInStep(o.env, o, (await controlScope(o.env, o.ctx).first<UploadRow>("photos_upload", { id: upload.id }))!)).row;
    if (now?.state === "done" && now.result_id === now.asset_id) await settle(j, item, "added", null, now.result_id);
    else if (now?.state !== "checking") await o.s.update("photos_import_item", { import_id: row.id, ref: item.ref, state: "pending" }, { upload_id: null });
  }
}

export async function handleImportAct(request: Request, env: Env, org: string, id: string, act: string, actorId: string, requestId: string): Promise<Response> {
  const m = await mine(env, org, id, actorId, requestId);
  if (m instanceof Response) return m;
  const { o, row } = m;
  const now = Date.now();
  const at = { id, run: row.run, state: row.state };
  const conflict = (what: string) => errorResponse("conflict", what, 409, requestId);
  if (act === "cancel") {
    // The run goes up, so that whatever is at work on it finds nothing of its own.
    if (row.state !== "running" || (await o.s.update("photos_import", at, { state: "cancelled", run: row.run + 1, problem: null, updated_at: now, finished_at: now })) === 0) return conflict("This import is not running");
    await endUploads(o, row);
    return handleImport(env, org, id, actorId, requestId);
  }
  if (row.state === "running" || row.state === "undoing") return conflict("This import is still running");
  if ((await o.s.count("photos_import", { state: { in: ["running", "undoing"] } })) >= RUNNING) return errorResponse("limit_reached", `Up to ${RUNNING} imports run at one time; wait for one to end`, 409, requestId);
  const again = { run: row.run + 1, waits: 0, problem: null, updated_at: now, finished_at: null };
  if (act === "undo") {
    if (row.state === "undone" || (await o.s.count("photos_import_item", { import_id: id, state: "added" })) === 0) return conflict("Nothing this import added is left to undo");
    if ((await o.s.update("photos_import", at, { ...again, state: "undoing" })) === 0) return conflict("This import was changed a moment ago");
    return go(o, id);
  }
  if (row.state === "undone") return conflict("This import was undone; start a new one");
  const undoing = (await o.s.count("photos_import_item", { import_id: id, state: "undone" })) > 0;
  // One that stopped while it was being undone goes on with that.
  if (undoing) return (await o.s.update("photos_import", at, { ...again, state: "undoing" })) ? go(o, id) : conflict("This import was changed a moment ago");
  const role = o.viewer.libraries.get(row.library_id);
  if (role !== "owner" && role !== "editor") return errorResponse("library_forbidden", "You can no longer add to this library", 403, requestId);
  const encrypted = await refuseEncrypted(o, row.library_id);
  if (encrypted) return encrypted;
  if (row.kind === "picker" && !row.credential_ref) return conflict("This selection has ended; start a new import");
  const ref = row.kind === "immich" ? await keyFor(o, row, await bodyOf(request)) : row.credential_ref;
  if (ref instanceof Response) return ref;
  // What is added now goes into the albums too.
  const phase = row.phase === "sets" ? { phase: "take" } : {};
  if ((await o.s.update("photos_import", at, { ...again, ...phase, state: "running", credential_ref: ref })) === 0) {
    if (ref && ref !== row.credential_ref) await eraseImportKey(env.INTEGRATIONS_WORKER, o.ctx.orgId, ref, requestId);
    return conflict("This import was changed a moment ago");
  }
  if (ref !== row.credential_ref) await forgetKey(env, o.ctx, row, requestId);
  await o.s.atomically([
    o.s.updateStatement("photos_import_item", { import_id: id, state: "failed" }, { state: "pending", reason: null, attempts: 0 }),
    o.s.updateStatement("photos_import_set", { import_id: id }, { next: "" }),
  ]);
  return go(o, id);
}

/** Where the key for a server is kept: the one there is, or one sent now. */
async function keyFor(o: Opened, row: ImportRow, b: Record<string, unknown>): Promise<string | Response> {
  const { env, ctx, requestId } = o;
  const { url, user } = JSON.parse(row.source) as ImmichSource;
  if (b.apiKey === undefined) return row.credential_ref ?? errorResponse("key_needed", "The API key was erased when this import ended; send it again", 409, requestId);
  const at = await immichOf({ url, apiKey: b.apiKey }, requestId);
  if (at instanceof Response) return at;
  if (at.checked.user !== user) return errorResponse("validation_failed", "apiKey: this import was started with another person's key; start a new one instead", 400, requestId);
  return storeImportKey(env.INTEGRATIONS_WORKER, { orgId: ctx.orgId, actorId: row.user_id, provider: "immich", apiKey: at.apiKey }, requestId);
}

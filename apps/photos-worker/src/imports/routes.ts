import type { ImportCounts, ImportItem, ImportItemState, PhotoImport } from "@saas/contracts/photos-imports";
import { controlScope, encryptedOf, importCounts, newId } from "@saas/photos-db";
import { orgRole } from "../access.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse } from "../http.js";
import { bodyOf, iso, open, openLibrary, pageResponse, type Opened } from "../open.js";
import { folderName } from "../storage-names.js";
import { startImport } from "./engine.js";
import type { FolderSource } from "./folder.js";
import type { Cursor, ImportRow, ItemRow } from "./job.js";

// Imports (import design §2; PXM-1).
//
//   POST …/photos/libraries/{lib}/imports        {kind: "folder", connectionId, folder}
//   GET  …/photos/imports                        mine, newest first
//   GET  …/photos/imports/{imp}
//   GET  …/photos/imports/{imp}/items            ?state=&cursor=: what became of each file
//   POST …/photos/imports/{imp}:cancel           what is added stays
//   POST …/photos/imports/{imp}:resume           goes on, and tries what failed again
//   POST …/photos/imports/{imp}:undo             what it added goes into the trash; files stay as they are
//
// An import is its starter's alone: it shows the names of files in their storage.

const ONE = "\\/v1\\/organizations\\/([^/]+)\\/photos\\/imports\\/(imp_[0-9A-HJKMNP-TV-Z]{26})";
export const LIBRARY_IMPORTS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/imports$/;
export const IMPORTS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/imports$/;
export const IMPORT_RE = new RegExp(`^${ONE}$`);
export const IMPORT_ITEMS_RE = new RegExp(`^${ONE}\\/items$`);
export const IMPORT_ACT_RE = new RegExp(`^${ONE}:(cancel|resume|undo)$`);

const CONNECTION_RE = /^con_[0-9A-HJKMNP-TV-Z]{26}$/;
const STATES: ImportItemState[] = ["pending", "added", "duplicate", "skipped", "failed", "undone"];
const PAGE = 100;
/** At one time, in a workspace. */
const RUNNING = 3;

export async function importWire(o: Opened, r: ImportRow): Promise<PhotoImport> {
  const n = await importCounts(o.env, o.ctx, r.id);
  const counts: ImportCounts = {
    found: Object.values(n).reduce((a, b) => a + b, 0), waiting: n.pending ?? 0, added: n.added ?? 0, duplicate: n.duplicate ?? 0, skipped: n.skipped ?? 0, failed: n.failed ?? 0, undone: n.undone ?? 0,
    otherFiles: (JSON.parse(r.cursor) as Cursor).other ?? 0,
  };
  const source = JSON.parse(r.source) as FolderSource;
  return {
    id: r.id, libraryId: r.library_id, kind: r.kind, source: { connectionId: source.connectionId, folder: source.folder.replace(/\/$/, "") }, state: r.state,
    phase: r.state === "running" && (r.phase === "find" || r.phase === "take") ? r.phase : null, counts, problem: r.problem,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), finishedAt: r.finished_at === null ? null : iso(r.finished_at),
  };
}

/** An import reads files as they are, and an encrypted library takes only files encrypted in an app: nothing is read for it. */
async function refuseEncrypted(o: Opened, lib: string): Promise<Response | null> {
  return (await encryptedOf(o.env, o.ctx, [lib])).size ? errorResponse("encryption_required", "This library is encrypted: photos are added to it in an app, which encrypts them first. Import into another library", 409, o.requestId) : null;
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
  if (b.kind !== "folder") return errorResponse("validation_failed", "kind: folder", 400, requestId);
  const source = await folderSource(o, org, actor, b);
  if (source instanceof Response) return source;
  const running = await o.s.select<{ source: string; library_id: string }>("photos_import", { state: { in: ["running", "undoing"] } }, { columns: ["source", "library_id"], limit: RUNNING });
  if (running.some((r) => r.library_id === lib && r.source === JSON.stringify(source))) return errorResponse("conflict", "This is being imported already", 409, requestId);
  if (running.length >= RUNNING) return errorResponse("limit_reached", `Up to ${RUNNING} imports run at one time; wait for one to end`, 409, requestId);
  const now = Date.now();
  const id = newId("imp", now);
  await o.s.insert("photos_import", { id, library_id: lib, user_id: actor.id, kind: "folder", source: JSON.stringify(source), state: "running", phase: "find", created_at: now, updated_at: now });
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
  const rows = await o.s.select<ImportRow>("photos_import", { user_id: actorId }, { orderBy: [["created_at", "desc"]], limit: 50 });
  return successResponse(await Promise.all(rows.map((r) => importWire(o, r))), requestId);
}

async function mine(env: Env, org: string, id: string, actorId: string, requestId: string): Promise<{ o: Opened; row: ImportRow } | Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const row = await o.s.first<ImportRow>("photos_import", { id, user_id: actorId });
  return row ? { o, row } : errorResponse("not_found", "No such import", 404, requestId);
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

export async function handleImportAct(env: Env, org: string, id: string, act: string, actorId: string, requestId: string): Promise<Response> {
  const m = await mine(env, org, id, actorId, requestId);
  if (m instanceof Response) return m;
  const { o, row } = m;
  const now = Date.now();
  const at = { id, run: row.run, state: row.state };
  const conflict = (what: string) => errorResponse("conflict", what, 409, requestId);
  if (act === "cancel") {
    // The run goes up, so that whatever is at work on it finds nothing of its own.
    if (row.state !== "running" || (await o.s.update("photos_import", at, { state: "cancelled", run: row.run + 1, problem: null, updated_at: now, finished_at: now })) === 0) return conflict("This import is not running");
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
  if ((await o.s.update("photos_import", at, { ...again, state: "running" })) === 0) return conflict("This import was changed a moment ago");
  await o.s.update("photos_import_item", { import_id: id, state: "failed" }, { state: "pending", reason: null, attempts: 0 });
  return go(o, id);
}

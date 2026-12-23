import type { CameraFolder } from "@saas/contracts/photos";
import { contextForTenant, controlScope, encryptedOf, dueCameraFolders, fileIndex, indexScope, newId, viewerOf } from "@saas/photos-db";
import { typeOf } from "@saas/media";
import { orgRole, type OrgRole } from "./access.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { bodyOf, inScope, iso, open, openLibrary, type Opened } from "./open.js";
import { MAX_UPLOAD } from "./upload.js";
import { startUpload } from "./uploads.js";

// Camera folders (large-uploads design §3; PXU-8), the way in for a phone's
// large videos. The Immich app sends a file in one request, and Cloudflare
// refuses one over 100 MB before a Worker sees it. A cloud's own app has no such
// limit: it copies the video to OneDrive, Dropbox or Nextcloud, the file index
// finds it there, and it becomes a photo like any other, with copies where the
// library's photos have them. The file in the camera folder is only read.
//
//   GET, POST …/photos/camera-folders
//   DELETE    …/photos/camera-folders/{cam}
//
// Only files the app could not send are taken. The rest it sends itself, and a
// cloud's app may have converted its copy, which would make two photos of one.

const FOLDERS = "\\/v1\\/organizations\\/([^/]+)\\/photos\\/camera-folders";
export const CAMERA_FOLDERS_RE = new RegExp(`^${FOLDERS}$`);
export const CAMERA_FOLDER_RE = new RegExp(`^${FOLDERS}\\/(cam_[0-9A-HJKMNP-TV-Z]{26})$`);
const CONNECTION_RE = /^con_[0-9A-HJKMNP-TV-Z]{26}$/;
const LIBRARY_RE = /^lib_[0-9A-HJKMNP-TV-Z]{26}$/;
/** What PixelRoll itself keeps on a connection: originals by their asset id, and what is made from them. */
const OURS_RE = /(^|\/)(ast_[0-9A-HJKMNP-TV-Z]{26}|\.photos\/|\.pixelroll)/;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** What `startUpload` answers for a file that is someone else's locked photo. */
const HIDDEN_CODE = "conflict";
/** Its own, so that it and the uploads' have a Worker's 1,000 requests each. */
export const CRON_CAMERA = "2-59/5 * * * *";
const MOST = 20;
/** The file index itself is some minutes behind. */
const EVERY_MS = 10 * MINUTE;
/** A file that was changed a moment ago may not be all there. */
const SETTLED_MS = 5 * MINUTE;
const PER_ROUND = 3;
/** Fetched at one time for one person: each is a file of hundreds of megabytes, twice over the wire. */
const UNDER_WAY = 6;
const ATTEMPTS = 3;

interface Row {
  id: string;
  user_id: string;
  library_id: string;
  connection_id: string;
  folder: string;
  state: "on" | "stopped";
  reason: string | null;
  checked_at: number;
  created_at: number;
}

const view = (r: Row): CameraFolder => ({
  id: r.id, connectionId: r.connection_id, folder: r.folder.replace(/\/$/, ""), libraryId: r.library_id, state: r.state, reason: r.reason as CameraFolder["reason"],
  checkedAt: r.checked_at ? iso(r.checked_at) : null, createdAt: iso(r.created_at),
});

const manages = (role: OrgRole): boolean => role === "owner" || role === "admin";

/** The names in someone's cloud are for those who may see its files: owners and admins (storage-hub, files.ts). */
async function forManager(env: Env, org: string, actor: { id: string; type: string }, requestId: string): Promise<Opened | Response> {
  const role = await orgRole(env.MEMBERSHIP_WORKER, actor, org, requestId);
  if (role === "unknown") return errorResponse("internal_error", "Membership service unavailable", 503, requestId);
  if (!manages(role)) return errorResponse("forbidden", "Only an owner or admin of the workspace can use its storage's folders", 403, requestId);
  return open(env, org, actor.id, requestId);
}

/** A folder's path as the file index has it, with its last slash; null when it is not one. */
export function folderName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const parts = v.normalize("NFC").split("/").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === "." || p === ".." || /[\u0000-\u001f\u007f]/.test(p))) return null;
  const path = `${parts.join("/")}/`;
  return path.length <= 512 && !OURS_RE.test(path) ? path : null;
}

export async function handleCameraFolders(request: Request, env: Env, org: string, actor: { id: string; type: string }, requestId: string): Promise<Response> {
  const o = await forManager(env, org, actor, requestId);
  if (o instanceof Response) return o;
  const c = controlScope(env, o.ctx);
  if (request.method === "GET") {
    return successResponse((await c.select<Row>("photos_camera_folder", {}, { orderBy: [["created_at", "asc"]], limit: MOST })).filter((r) => inScope(o, r.library_id)).map(view), requestId);
  }
  const b = await bodyOf(request);
  const folder = folderName(b.folder);
  if (!folder) return errorResponse("validation_failed", "folder: a folder's path on the connection, such as Pictures/Camera Roll", 400, requestId);
  if (typeof b.connectionId !== "string" || !CONNECTION_RE.test(b.connectionId) || typeof b.libraryId !== "string" || !LIBRARY_RE.test(b.libraryId)) return errorResponse("validation_failed", "connectionId and libraryId are needed", 400, requestId);
  const library = await openLibrary(env, org, b.libraryId, actor.id, requestId, "write");
  if (library instanceof Response) return library;
  if ((await encryptedOf(env, library.ctx, [b.libraryId])).size > 0) return errorResponse("encryption_required", "An encrypted library takes only files encrypted in its people's own apps, which a cloud's folder has none of", 409, requestId);
  if ((await c.count("storage_connection", { id: b.connectionId, state: { not: "removed" } })) === 0) return errorResponse("not_found", "No such connection", 404, requestId);
  const same = { connection_id: b.connectionId, folder, library_id: b.libraryId };
  if ((await c.count("photos_camera_folder", same)) > 0) return errorResponse("conflict", "This folder is a camera folder of that library already", 409, requestId);
  if ((await c.count("photos_camera_folder")) >= MOST) return errorResponse("limit_reached", `A workspace has at most ${MOST} camera folders`, 409, requestId);
  const row: Row = { id: newId("cam"), user_id: actor.id, ...same, state: "on", reason: null, checked_at: 0, created_at: Date.now() };
  await c.insert("photos_camera_folder", { ...row });
  return successResponse(view(row), requestId, 201);
}

export async function handleCameraFolder(env: Env, org: string, id: string, actor: { id: string; type: string }, requestId: string): Promise<Response> {
  const o = await forManager(env, org, actor, requestId);
  if (o instanceof Response) return o;
  const c = controlScope(env, o.ctx);
  const row = await c.first<Pick<Row, "library_id">>("photos_camera_folder", { id }, { columns: ["library_id"] });
  if (!row || !inScope(o, row.library_id) || (await c.delete("photos_camera_folder", { id })) === 0) return errorResponse("not_found", "No such camera folder", 404, requestId);
  await o.s.delete("photos_camera_file", { folder_id: id });
  return successResponse({ id, removed: true }, requestId);
}

/** Every ten minutes: large files that are new in a camera folder are fetched. Returns how many were started. */
export async function sweepCameraFolders(env: Env, now = Date.now()): Promise<number> {
  if (!env.DB_CONTROL || !env.STORAGE_HUB_WORKER) return 0;
  let started = 0;
  for (const { id, tenantId } of await dueCameraFolders(env, now - EVERY_MS, 10)) {
    try {
      started += await lookThrough(env, tenantId, id, now);
    } catch (err) {
      console.warn(JSON.stringify({ level: "warn", msg: "photos.camera_folder_failed", folder: id, error: err instanceof Error ? err.name : "unknown" }));
    }
  }
  return started;
}

async function lookThrough(env: Env, tenantId: string, id: string, now: number): Promise<number> {
  const all = await contextForTenant(env, tenantId, "cron:camera-folders");
  const row = all && (await controlScope(env, all).first<Row>("photos_camera_folder", { id, state: "on" }));
  const ctx = row && (await contextForTenant(env, tenantId, row.user_id));
  if (!row || !ctx) return 0;
  const c = controlScope(env, ctx);
  const requestId = `camera_${id}`;
  // To the back of the line first, so one that fails does not hold up the rest.
  // Two rounds at once would fetch a file twice: the row goes to the one that finds it as it was.
  if ((await c.update("photos_camera_folder", { id, state: "on", checked_at: row.checked_at }, { checked_at: now })) === 0) return 0;

  // As if they asked now: what they may no longer do is not done for them.
  const role = await orgRole(env.MEMBERSHIP_WORKER, { id: row.user_id, type: row.user_id.startsWith("usr_") ? "user" : "service_principal" }, ctx.orgId, requestId);
  if (role === "unknown") return 0;
  const o: Opened = { env, ctx, s: indexScope(env, ctx), viewer: await viewerOf(env, ctx), requestId };
  const stop = async (reason: NonNullable<CameraFolder["reason"]>) => (await c.update("photos_camera_folder", { id }, { state: "stopped", reason }), 0);
  if (!manages(role)) return stop("not_a_manager");
  if (!["owner", "editor"].includes(o.viewer.libraries.get(row.library_id) ?? "")) return stop("library_forbidden");
  if ((await encryptedOf(env, ctx, [row.library_id])).size > 0) return stop("library_encrypted");
  const [connection] = await c.select<{ state: string }>("storage_connection", { id: row.connection_id }, { columns: ["state"], limit: 1 });
  if (!connection || connection.state === "removed") return stop("connection_removed");
  if (connection.state === "paused") return 0;

  let room = UNDER_WAY - (await c.count("photos_upload", { user_id: row.user_id, state: "checking" }));
  let started = 0;
  const files = await fileIndex(env, ctx, row.connection_id).fresh(row.folder, id, { over: MAX_UPLOAD, before: now - SETTLED_MS, now, limit: 40 });
  for (const f of files) {
    const note = (upload_id: string | null, attempts: number, retry_at: number | null) =>
      o.s.atomically([o.s.upsertStatement("photos_camera_file", ["tenant_id", "folder_id", "ref"], { folder_id: id, ref: f.ref, version: f.version, upload_id, attempts, retry_at, at: now })]);
    const name = f.name.split("/").pop()!;
    const mime = OURS_RE.test(f.name) ? null : typeOf("", name);
    if (!mime) {
      await note(null, 1, null);
      continue;
    }
    if (f.uploadId) {
      const before = await c.first<{ state: string; error: string | null }>("photos_upload", { id: f.uploadId }, { columns: ["state", "error"] });
      if (before?.state === "open" || before?.state === "checking") {
        await note(f.uploadId, f.attempts, now + DAY);
        continue;
      }
      // Done, given up by a person, or tried often enough.
      if (before?.state !== "failed" || f.attempts >= ATTEMPTS || before.error?.includes(`"${HIDDEN_CODE}"`)) {
        await note(f.uploadId, f.attempts, null);
        continue;
      }
    }
    if (room <= 0 || started >= PER_ROUND) break;
    const about = { mime, name, takenAt: f.modifiedAt ?? now, folder: null, favourite: false, deviceId: null, deviceAssetId: null, liveVideoId: null };
    // Some storage tells the SHA-1; elsewhere it is known once the file is read.
    const checksum = f.checksumKind === "sha1" && f.checksum && /^[0-9a-f]{40}$/i.test(f.checksum) ? f.checksum.toLowerCase() : null;
    const got = await startUpload(env, o, row.library_id, { about, sizeBytes: f.sizeBytes, checksum }, null, { connectionId: row.connection_id, ref: f.ref });
    if (got instanceof Response) {
      const code = ((await got.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
      // The storage does not answer, or there is none: true of every file here.
      if (got.status >= 500 || code === "no_connections") break;
      // Too large for what there is, or no room for it: true of this one, and it may change.
      // Somebody's locked photo is this same file: that is for good, and said to nobody.
      await note(null, f.attempts, code === HIDDEN_CODE ? null : now + 6 * HOUR);
      continue;
    }
    if (got.answer.duplicate) {
      await note(null, f.attempts + 1, null);
      continue;
    }
    await note(got.answer.upload.id, f.attempts + 1, now + DAY);
    room--;
    started++;
  }
  return started;
}

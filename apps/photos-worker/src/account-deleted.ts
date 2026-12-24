import type { ErasureStep, FilesToGo } from "@saas/contracts/deletion";
import { createSqlExecutor } from "@saas/db/d1";
import { endingWorkspace, leavingWorkspace, noteWorkspace, type DeletionWorkspace } from "@saas/db/erasure";
import { controlScope, erasePersonRows, eraseTenant, filesToGo, forgetTenant, indexScope, ownedLibraries, privateAssets, releaseFiles, resolveTenant, shutTenant, type TenantContext } from "@saas/photos-db";
import { orgUuid } from "./access.js";
import { eraseImportKey } from "./ai/custody.js";
import { forgetRunner } from "./ai/ai-runner.js";
import { forgetPeople } from "./ai/people-index.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { endMember } from "./member-ended.js";
import { askKeeper } from "./placement.js";
import { endTenant } from "./storage-client.js";
import { deleteFiles, erase } from "./trash.js";

// The photos of an account that is deleted (PXN-2). From identity-worker only,
// over its binding, again and again until the answer is `done`:
//   POST /v1/internal/organizations/{org}:ended                   a workspace that ends
//   POST /v1/internal/organizations/{org}/members/{usr}:deleted   a person's part of one that goes on
//
//   GET  /v1/internal/organizations/{org}:files                   what would go, to say before it does
//
// Neither takes the caller's word for anything. Whether a workspace ends, who
// left, and whether the files were to go is read from the record that was made
// when the account closed (@saas/db/erasure). Without one nothing is touched.
//
// Files. Left alone, all of them, unless the person said that they are to go.
// Then those that PixelRoll wrote are deleted, and never one that was the
// person's before it was a photo (PXM-1). A storage that does not let them go
// is asked again for a week; what is still there then is counted and said.

export const ENDED_RE = /^\/v1\/internal\/organizations\/(org_[0-9a-f]{32})(?::ended|\/members\/(usr_[0-9A-Za-z_-]{1,64}):deleted)$/;
const FILES_RE = /^\/v1\/internal\/organizations\/(org_[0-9a-f]{32}):files$/;
/** Files asked for in one call. Each takes some requests, of which a call has a thousand. */
const FILES = 150;
/** Photos in one call. */
const PHOTOS = 500;
export const GIVE_UP_MS = 7 * 86_400_000;
/** Work that began before may still write something: it is looked at once more after this. */
export const SETTLE_MS = 10 * 60_000;

/**
 * A piece of the files that are to go. Answers how many are left when there is
 * no more to wait for, or null while there is, with whether some are due now. A
 * storage has a week from the last file it let go, or from the first try.
 */
async function filesGone(env: Env, ctx: TenantContext, w: DeletionWorkspace, requestId: string, now: number): Promise<{ left: number } | { left: null; soon: boolean }> {
  const s = indexScope(env, ctx);
  const tell = { gone: 0 };
  await deleteFiles(env, ctx, s, FILES, requestId, now, tell);
  if (tell.gone > 0 || !w.filesAt) await noteWorkspace(createSqlExecutor(env.PLATFORM_DB!), w, { filesAt: new Date(now) });
  const until = (tell.gone > 0 || !w.filesAt ? now : Date.parse(w.filesAt)) + GIVE_UP_MS;
  const waits = async (before: number) => (await s.first("photos_file_delete", { not_before: { lte: before } }, { columns: ["id"] })) !== null;
  // Those a provider holds for longer than we wait are left there, too.
  if (now < until && (await waits(until - 1))) return { left: null, soon: await waits(now) };
  return { left: await s.count("photos_file_delete") };
}

async function workspaceEnds(env: Env, ctx: TenantContext, w: DeletionWorkspace, requestId: string, now: number): Promise<ErasureStep> {
  const db = createSqlExecutor(env.PLATFORM_DB!);
  await shutTenant(env, ctx, now);
  if (w.files === "delete") {
    if (!(await releaseFiles(env, ctx, now)).done) return { done: false, soon: true };
    const files = await filesGone(env, ctx, w, requestId, now);
    if (files.left === null) return { done: false, soon: files.soon };
    if (files.left > 0) await noteWorkspace(db, w, { filesLeft: files.left });
  }
  // What Durable Objects keep: these rows say which there are. Nothing is asked of the storage after this.
  if (env.STORAGE_HUB_WORKER) {
    const hub = await endTenant(env.STORAGE_HUB_WORKER, ctx.tenantId, requestId);
    if (!hub.done) return { done: false, soon: hub.soon === true };
  }
  for (const l of await controlScope(env, ctx).select<{ id: string }>("photos_library", {}, { columns: ["id"] })) await forgetPeople(env, ctx.tenantId, l.id);
  await forgetRunner(env, ctx.tenantId);
  // Cloudflare still has a name of theirs: only this row says which (immich-gateway-worker gives it back).
  if ((await controlScope(env, ctx).count("immich_hostname")) > 0) return { done: false, soon: false };
  const { rows, done } = await eraseTenant(env, ctx);
  if (!done) return { done: false, soon: true };
  if (rows === 0 && w.emptyAt && now - Date.parse(w.emptyAt) >= SETTLE_MS) {
    await forgetTenant(env, ctx);
    // A workspace has had more than one, once: the next call finds it.
    return { done: false, soon: true };
  }
  if (!w.emptyAt) await noteWorkspace(db, w, { emptyAt: new Date(now) });
  return { done: false, soon: false };
}

async function personLeaves(env: Env, ctx: TenantContext, w: DeletionWorkspace, userId: string, requestId: string, now: number): Promise<ErasureStep> {
  const s = indexScope(env, ctx);
  // Links first: they are open to anyone.
  await endMember(env, ctx, userId, now);
  for (const i of await s.select<{ id: string; credential_ref: string }>("photos_import", { user_id: userId, credential_ref: { not: null } }, { columns: ["id", "credential_ref"] })) {
    await eraseImportKey(env.INTEGRATIONS_WORKER, ctx.orgId, i.credential_ref, requestId);
    await s.update("photos_import", { id: i.id }, { credential_ref: null });
  }
  await s.update("photos_import", { user_id: userId, state: { in: ["running", "undoing"] } }, { state: "cancelled", updated_at: now, finished_at: now });
  const alone = (await ownedLibraries(env, ctx, userId)).filter((l) => l.heir === null).map((l) => l.id);
  for (let n = 0; n < PHOTOS; n += 100) {
    const ids = await privateAssets(env, ctx, userId, alone, 100);
    if (ids.length === 0) break;
    // The storage is the workspace's, and so is its trash: without the wish that they go, the photos' own files stay.
    const gone = await erase(env, ctx, s, ids, requestId, undefined, now, w.files === "delete" ? { anywhere: true, filesNow: true } : { unwanted: true, files: "caller" });
    // Somebody else is deleting them at this moment.
    if (gone.length === 0) return { done: false, soon: false };
  }
  await askKeeper(env, ctx, requestId);
  await deleteFiles(env, ctx, s, FILES, requestId, now);
  if ((await privateAssets(env, ctx, userId, alone, 1)).length) return { done: false, soon: true };
  for (const id of alone) await forgetPeople(env, ctx.tenantId, id);
  await erasePersonRows(env, ctx, userId);
  return { done: true };
}

/** Null when the route is not one of these, or the caller is not the one it is for. */
export async function accountDeleted(request: Request, env: Env, pathname: string, requestId: string, now = Date.now()): Promise<Response | null> {
  if (request.headers.get("x-internal-actor") !== "identity-worker" || request.headers.has("x-actor-subject-id")) return null;
  const files = request.method === "GET" ? FILES_RE.exec(pathname) : null;
  if (files) {
    const of = await resolveTenant(env, files[1]!, "deletion");
    return successResponse((of ? await filesToGo(env, of) : { storage: [], encryptedLibraries: 0 }) satisfies FilesToGo, requestId);
  }
  const m = ENDED_RE.exec(pathname);
  if (!m) return null;
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const [org, userId] = [m[1]!, m[2]];
  const db = createSqlExecutor(env.PLATFORM_DB);
  const at = new Date(now);
  const w = userId ? await leavingWorkspace(db, orgUuid(org)!, userId, at) : await endingWorkspace(db, orgUuid(org)!, at);
  if (!w) return errorResponse("precondition_failed", "No deleted account says so", 409, requestId);
  const ctx = await resolveTenant(env, org, "deletion");
  if (!ctx) return successResponse({ done: true } satisfies ErasureStep, requestId);
  return successResponse(userId ? await personLeaves(env, ctx, w, userId, requestId, now) : await workspaceEnds(env, ctx, w, requestId, now), requestId);
}

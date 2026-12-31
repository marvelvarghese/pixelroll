import type { PhotosHealth } from "@saas/contracts/photos";
import { accountDeleted } from "./account-deleted.js";
import { memberEnded } from "./member-ended.js";
import { requireMember } from "./access.js";
import { AI_ROUTES } from "./ai/routes.js";
import type { Env } from "./env.js";
import { errorResponse, requestIdOf, successResponse } from "./http.js";
import { probeDb, probeImages, probeIndexShards, probeMedia, probeStorageHub } from "./probes.js";
import {
  ASSET_RE,
  ASSETS_RE,
  BUCKET_RE,
  BUCKETS_RE,
  handleAsset,
  handleBucket,
  handleBuckets,
  handleCurrentTenant,
  handleEnsureTenant,
  handleLibraries,
  handleLibrary,
  handleLibraryMember,
  handleLibraryMembers,
  handleUpload,
  LIBRARY_RE,
  LIBRARY_MEMBER_RE,
  LIBRARY_MEMBERS_RE,
  TENANT_CURRENT_RE,
  TENANTS_RE,
} from "./library.js";
import { ENCRYPTED_STILL_RE, ENCRYPTION_RE, handleEncryptedStill, handleEncryption, LIBRARIES_RE } from "./encryption.js";
import { ACTIVITIES_RE, ACTIVITY_COUNT_RE, ACTIVITY_RE, handleActivities, handleActivity, handleActivityCount } from "./activities.js";
import {
  ALBUM_ASSETS_RE,
  ALBUM_MEMBER_RE,
  ALBUM_RE,
  ALBUM_REMOVE_RE,
  ALBUMS_RE,
  handleAlbum,
  handleAlbumAssets,
  handleAlbumMember,
  handleAlbumRemove,
  handleAlbums,
} from "./albums.js";
import { handlePartner, handlePartners, PARTNER_RE, PARTNERS_RE } from "./partners.js";
import { visit } from "./share-visit.js";
import { handleLink, handleLinkAssets, handleLinks, LINK_ASSETS_RE, LINK_RE, LINK_RENEW_RE, LINKS_RE } from "./shared-links.js";
import { ARCHIVE_RE, handleArchive, handlePlan, PLAN_RE } from "./downloads.js";
import { handleUpdate, UPDATE_RE } from "./edits.js";
import { FOLDERS_RE, handleFolders, FOLDER_PATHS_RE, handleFolderPaths } from "./folders.js";
import { handleMemories, handleMemory, handleSavedMemories, MEMORIES_RE, MEMORIES_SAVED_RE, MEMORY_RE } from "./memories.js";
import { handlePictureEdit, PICTURE_EDIT_RE } from "./picture-edits.js";
import { handleReplace, REPLACE_RE } from "./replace.js";
import { CLEANUP_RE, handleCleanup, handleKeep, handleTrip, handleTripAnswer, handleTrips, KEEP_RE, TRIP_ANSWER_RE, TRIP_RE, TRIPS_RE } from "./tidy.js";
import { CLUSTERS_RE, FEATURE_OFF_RE, featureOff, handleMap, handlePlaces, handleSearch, handleStats, handleSuggest, MARKERS_RE, PLACES_RE, SEARCH_RE, STATS_RE, SUGGEST_RE, handleReverse, handleSearchAs, REVERSE_RE, SEARCH_AS_RE } from "./search.js";
import { handleStack, handleStacks, handleStacksRemove, STACK_RE, STACKS_RE, STACKS_REMOVE_RE } from "./stacks.js";
import { handleTag, handleTags, handleTagsAssign, TAG_RE, TAGS_ASSIGN_RE, TAGS_RE } from "./tags.js";
import { handleTrash, handleTrashAct, handleTrashAll, TRASH_ACT_RE, TRASH_ALL_RE, TRASH_RE, type Wait } from "./trash.js";
import { FEED_ACK_RE, FEED_RE, handleFeed, handleFeedAck } from "./device-feed.js";
import { handleTimeline, handleTimelineBucket, TIMELINE_BUCKET_RE, TIMELINE_RE } from "./timeline.js";
import { handleStart, handleUploadComplete, handleUploadContent, handleUploadLinks, handleUploads, handleUpload as handleLargeUpload, UPLOAD_COMPLETE_RE, UPLOAD_CONTENT_RE, UPLOAD_LINKS_RE, UPLOAD_RE, UPLOADS_RE, UPLOADS_START_RE } from "./uploads.js";
import { CAMERA_FOLDER_RE, CAMERA_FOLDERS_RE, handleCameraFolder, handleCameraFolders } from "./camera-folders.js";
import { draftRoutes, isResumable } from "./resumable-draft.js";
import { handleImport, handleImportAct, handleImportCheck, handleImportConnect, handleImportItems, handleImports, handleImportSources, handleNewImport, IMPORT_ACT_RE, IMPORT_CONNECT_RE, IMPORT_ITEMS_RE, IMPORT_RE, IMPORT_SOURCES_RE, IMPORTS_RE, LIBRARY_CHECK_RE, LIBRARY_IMPORTS_RE } from "./imports/routes.js";
import { handleInspect, INSPECT_RE } from "./inspect.js";
import { handleProve, PROVE_RE } from "./prove.js";
import { handleMediaJobs, MEDIA_JOBS_RE } from "./media-jobs.js";
import { handleJobs, handleRetry, JOBS_RE, JOBS_RETRY_RE, handleServerUsage, USAGE_RE } from "./jobs.js";
import { CHANGES_RE, CHECK_RE, CURSORS_RE, VIEW_ANY_RE, VIEW_RE, handleChanges, handleCheck, handleCursors, handleView, handleViewAny } from "./feed.js";

const HEALTH_RE = /^\/v1\/organizations\/([^/]+)\/photos\/health$/;

/** Work that goes on after the answer. What fails is tried again by a cron. */
function waiter(ctx: ExecutionContext | undefined): Wait {
  return (work) => {
    const quiet = work.catch((err: unknown) => console.warn(JSON.stringify({ level: "warn", msg: "photos.background_failed", error: err instanceof Error ? err.name : "unknown" })));
    ctx?.waitUntil(quiet);
  };
}

/**
 * The Immich gateway says which libraries its virtual server shows; the answer
 * then leaves out everything else (`LIBRARY_SCOPE` in photos-db). It only
 * narrows what the actor sees, and api-edge does not pass it on.
 */
const SCOPE_HEADER = "x-photos-libraries";
function scoped(env: Env, request: Request): Env {
  const given = request.headers.get(SCOPE_HEADER);
  return given === null ? env : { ...env, LIBRARY_SCOPE: given.split(",").filter((id) => /^lib_[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) };
}

export async function route(request: Request, bindings: Env, ctx?: ExecutionContext): Promise<Response> {
  const env = scoped(bindings, request);
  const wait = waiter(ctx);
  const url = new URL(request.url);
  const requestId = requestIdOf(request);

  if (url.pathname === "/health") {
    return successResponse({ service: "photos-worker", environment: env.ENVIRONMENT }, requestId);
  }

  // Someone with a shared link: no actor, and none is looked at.
  if (url.pathname.startsWith("/v1/public/")) {
    return (await visit(request, env, url.pathname, requestId)) ?? errorResponse("not_found", "Route not found", 404, requestId);
  }

  // From another Worker of ours; api-edge forwards nothing under this path.
  const media = MEDIA_JOBS_RE.exec(url.pathname);
  if (media) return request.headers.get("x-internal-actor") ? handleMediaJobs(request, bindings, media, requestId) : errorResponse("unauthenticated", "Missing actor", 401, requestId);
  // From membership-worker and identity-worker, over their bindings: nobody is acting here.
  if (url.pathname.startsWith("/v1/internal/")) {
    return (await memberEnded(request, bindings, url.pathname, requestId)) ?? (await accountDeleted(request, bindings, url.pathname, requestId)) ?? errorResponse("not_found", "Route not found", 404, requestId);
  }

  // Reached only through api-edge, which authenticates and sets the actor.
  const actorId = request.headers.get("x-actor-subject-id");
  if (!actorId) return errorResponse("unauthenticated", "Missing actor", 401, requestId);
  const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };

  const health = HEALTH_RE.exec(url.pathname);
  if (health) {
    if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const org = health[1]!;
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, org, requestId);
    if (denied) return denied;
    const [controlShard, indexShards, images, storageHub] = await Promise.all([
      probeDb(env.DB_CONTROL),
      probeIndexShards(env),
      probeImages(env),
      probeStorageHub(env, org, requestId),
    ]);
    const media = probeMedia(env);
    const workflow = { bound: Boolean(env.ASSET_PIPELINE), ok: Boolean(env.ASSET_PIPELINE) };
    const ok = controlShard.ok && indexShards.every((s) => s.ok) && images.ok && media.ok && workflow.ok && storageHub.ok;
    const data: PhotosHealth = {
      service: "photos-worker",
      environment: env.ENVIRONMENT,
      status: ok ? "ok" : "degraded",
      checks: { controlShard, indexShards, images, media, workflow, storageHub },
    };
    return successResponse(data, requestId);
  }

  for (const [ROUTE_RE, methods, handler] of AI_ROUTES) {
    const m = ROUTE_RE.exec(url.pathname);
    if (!m) continue;
    const need = methods[request.method];
    if (!need) return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, m[1]!, requestId, need);
    if (denied) return denied;
    return handler({ request, env, url, org: m[1]!, params: m.slice(2), actorId: actor.id, requestId });
  }

  const routes: [RegExp, string[], (m: RegExpExecArray) => Promise<Response>][] = [
    [TENANTS_RE, ["POST"], (m) => handleEnsureTenant(env, m[1]!, actor.id, requestId)],
    [TENANT_CURRENT_RE, ["GET"], (m) => handleCurrentTenant(env, m[1]!, actor.id, requestId)],
    // The resumable-upload draft: to the same address as a whole file, and to the upload it makes.
    ...(isResumable(request) ? draftRoutes(request, env, actor.id, requestId) : []),
    [ASSETS_RE, ["POST"], (m) => handleUpload(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [UPLOADS_START_RE, ["POST"], (m) => handleStart(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [UPLOADS_RE, ["GET"], (m) => handleUploads(env, m[1]!, actor.id, requestId)],
    [UPLOAD_RE, ["GET", "DELETE"], (m) => handleLargeUpload(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [UPLOAD_LINKS_RE, ["POST"], (m) => handleUploadLinks(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [UPLOAD_CONTENT_RE, ["PUT"], (m) => handleUploadContent(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [UPLOAD_COMPLETE_RE, ["POST"], (m) => handleUploadComplete(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [CAMERA_FOLDERS_RE, ["GET", "POST"], (m) => handleCameraFolders(request, env, m[1]!, actor, requestId)],
    [CAMERA_FOLDER_RE, ["DELETE"], (m) => handleCameraFolder(env, m[1]!, m[2]!, actor, requestId)],
    [BUCKETS_RE, ["GET"], (m) => handleBuckets(env, m[1]!, m[2]!, actor.id, requestId)],
    [BUCKET_RE, ["GET"], (m) => handleBucket(request, env, m[1]!, m[2]!, m[3]!, actor.id, requestId)],
    // Before the asset itself, whose files are only read there.
    ...(request.method === "PUT" ? ([[REPLACE_RE, ["PUT"], (m) => handleReplace(request, env, wait, m[1]!, m[2]!, actor.id, requestId)]] as [RegExp, string[], (m: RegExpExecArray) => Promise<Response>][]) : []),
    [PICTURE_EDIT_RE, ["GET", "PUT", "DELETE"], (m) => handlePictureEdit(request, env, wait, m[1]!, m[2]!, actor.id, requestId)],
    [ASSET_RE, ["GET"], (m) => handleAsset(request, env, m[1]!, m[2]!, m[3], actor.id, requestId)],
    [LIBRARIES_RE, ["POST"], (m) => handleLibraries(request, env, m[1]!, actor.id, requestId)],
    [ENCRYPTION_RE, ["GET", "PUT"], (m) => handleEncryption(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [ENCRYPTED_STILL_RE, ["PUT"], (m) => handleEncryptedStill(request, env, m[1]!, m[2]!, m[3] as "thumbnail" | "preview", actor.id, requestId)],
    [LIBRARY_RE, ["PATCH"], (m) => handleLibrary(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [LIBRARY_MEMBERS_RE, ["GET"], (m) => handleLibraryMembers(env, m[1]!, m[2]!, actor.id, requestId)],
    [LIBRARY_MEMBER_RE, ["PUT", "DELETE"], (m) => handleLibraryMember(request, env, m[1]!, m[2]!, m[3]!, actor.id, requestId)],
    [TIMELINE_RE, ["GET"], (m) => handleTimeline(request, env, m[1]!, actor.id, requestId)],
    [TIMELINE_BUCKET_RE, ["GET"], (m) => handleTimelineBucket(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [ALBUMS_RE, ["GET", "POST"], (m) => handleAlbums(request, env, m[1]!, actor.id, requestId)],
    [ALBUM_RE, ["GET", "PATCH", "DELETE"], (m) => handleAlbum(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [ALBUM_ASSETS_RE, ["GET", "POST"], (m) => handleAlbumAssets(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [ALBUM_REMOVE_RE, ["POST"], (m) => handleAlbumRemove(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [ALBUM_MEMBER_RE, ["PUT", "DELETE"], (m) => handleAlbumMember(request, env, m[1]!, m[2]!, m[3]!, actor.id, requestId)],
    [ACTIVITIES_RE, ["GET", "POST"], (m) => handleActivities(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [ACTIVITY_COUNT_RE, ["GET"], (m) => handleActivityCount(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [ACTIVITY_RE, ["DELETE"], (m) => handleActivity(env, m[1]!, m[2]!, m[3]!, actor.id, requestId)],
    [PARTNERS_RE, ["GET"], (m) => handlePartners(env, m[1]!, actor.id, requestId)],
    [PARTNER_RE, ["PUT", "PATCH", "DELETE"], (m) => handlePartner(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [LINKS_RE, ["GET", "POST"], (m) => handleLinks(request, env, m[1]!, actor.id, requestId)],
    [LINK_RE, ["GET", "PATCH", "DELETE"], (m) => handleLink(request, env, m[1]!, m[2]!, false, actor.id, requestId)],
    [SEARCH_AS_RE, ["POST"], (m) => handleSearchAs(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [REVERSE_RE, ["GET"], () => handleReverse(request, requestId)],
    [FOLDER_PATHS_RE, ["GET"], (m) => handleFolderPaths(env, m[1]!, actor.id, requestId)],
    [USAGE_RE, ["GET"], (m) => handleServerUsage(env, m[1]!, actor.id, requestId)],
    [LINK_ASSETS_RE, ["POST"], (m) => handleLinkAssets(request, env, m[1]!, m[2]!, Boolean(m[3]), actor.id, requestId)],
    [LINK_RENEW_RE, ["POST"], (m) => handleLink(request, env, m[1]!, m[2]!, true, actor.id, requestId)],
    [UPDATE_RE, ["POST"], (m) => handleUpdate(request, env, m[1]!, actor.id, requestId)],
    [TAGS_RE, ["GET", "POST"], (m) => handleTags(request, env, m[1]!, actor.id, requestId)],
    [TAG_RE, ["PATCH", "DELETE"], (m) => handleTag(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [TAGS_ASSIGN_RE, ["POST"], (m) => handleTagsAssign(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [STACKS_RE, ["GET", "POST"], (m) => handleStacks(request, env, m[1]!, actor.id, requestId)],
    [STACK_RE, ["GET", "PATCH", "DELETE"], (m) => handleStack(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [STACKS_REMOVE_RE, ["POST"], (m) => handleStacksRemove(request, env, m[1]!, actor.id, requestId)],
    [MEMORIES_RE, ["GET"], (m) => handleMemories(request, env, m[1]!, actor.id, requestId)],
    [MEMORIES_SAVED_RE, ["GET"], (m) => handleSavedMemories(env, m[1]!, actor.id, requestId)],
    [MEMORY_RE, ["PATCH"], (m) => handleMemory(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [CLEANUP_RE, ["GET"], (m) => handleCleanup(env, m[1]!, actor.id, requestId)],
    [KEEP_RE, ["POST"], (m) => handleKeep(request, env, m[1]!, actor.id, requestId)],
    [TRIPS_RE, ["GET"], (m) => handleTrips(env, m[1]!, actor.id, requestId)],
    [TRIP_ANSWER_RE, ["POST"], (m) => handleTripAnswer(request, env, m[1]!, actor.id, requestId)],
    [TRIP_RE, ["GET"], (m) => handleTrip(env, m[1]!, m[2]!, m[3]!, actor.id, requestId)],
    [SEARCH_RE, ["POST"], (m) => handleSearch(request, env, m[1]!, actor.id, requestId)],
    [SUGGEST_RE, ["GET"], (m) => handleSuggest(request, env, m[1]!, actor.id, requestId)],
    [MARKERS_RE, ["GET"], (m) => handleMap(request, env, m[1]!, false, actor.id, requestId)],
    [CLUSTERS_RE, ["GET"], (m) => handleMap(request, env, m[1]!, true, actor.id, requestId)],
    [PLACES_RE, ["GET"], (m) => handlePlaces(request, env, m[1]!, actor.id, requestId)],
    [STATS_RE, ["GET"], (m) => handleStats(env, m[1]!, actor.id, requestId)],
    [FOLDERS_RE, ["GET"], (m) => handleFolders(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [TRASH_ACT_RE, ["POST"], (m) => handleTrashAct(request, env, wait, m[1]!, m[2]!, actor.id, requestId)],
    [TRASH_RE, ["GET"], (m) => handleTrash(request, env, m[1]!, actor.id, requestId)],
    [TRASH_ALL_RE, ["POST"], (m) => handleTrashAll(request, env, wait, m[1]!, m[2]!, actor.id, requestId)],
    [PLAN_RE, ["POST"], (m) => handlePlan(request, env, m[1]!, actor.id, requestId)],
    [ARCHIVE_RE, ["POST"], (m) => handleArchive(request, env, m[1]!, actor.id, requestId)],
    [LIBRARY_IMPORTS_RE, ["POST"], (m) => handleNewImport(request, env, m[1]!, m[2]!, actor, requestId)],
    [LIBRARY_CHECK_RE, ["POST"], (m) => handleImportCheck(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [IMPORT_SOURCES_RE, ["GET"], (m) => handleImportSources(env, m[1]!, actor.id, requestId)],
    [IMPORT_CONNECT_RE, ["POST"], (m) => handleImportConnect(request, env, m[1]!, actor.id, requestId)],
    [IMPORTS_RE, ["GET"], (m) => handleImports(env, m[1]!, actor.id, requestId)],
    [IMPORT_RE, ["GET"], (m) => handleImport(env, m[1]!, m[2]!, actor.id, requestId)],
    [IMPORT_ITEMS_RE, ["GET"], (m) => handleImportItems(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [IMPORT_ACT_RE, ["POST"], (m) => handleImportAct(request, env, m[1]!, m[2]!, m[3]!, actor.id, requestId)],
    [INSPECT_RE, ["POST"], () => handleInspect(request, env, requestId)],
    [JOBS_RE, ["GET"], (m) => handleJobs(request, env, m[1]!, actor.id, requestId)],
    [JOBS_RETRY_RE, ["POST"], (m) => handleRetry(request, env, m[1]!, actor.id, requestId)],
    [FEED_RE, ["GET"], (m) => handleFeed(request, env, m[1]!, actor.id, requestId)],
    [FEED_ACK_RE, ["POST"], (m) => handleFeedAck(request, env, m[1]!, actor.id, requestId)],
    [CHANGES_RE, ["GET"], (m) => handleChanges(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [VIEW_RE, ["GET"], (m) => handleView(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [PROVE_RE, ["POST"], (m) => handleProve(request, env, m[1]!, actor.id, requestId)],
    [VIEW_ANY_RE, ["POST"], (m) => handleViewAny(request, env, m[1]!, actor.id, requestId)],
    [CHECK_RE, ["POST"], (m) => handleCheck(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [CURSORS_RE, ["GET", "PUT", "DELETE"], (m) => handleCursors(request, env, m[1]!, actor.id, requestId)],
    // Last: the AI epic's own routes come before it, as they are built.
    [FEATURE_OFF_RE, ["GET", "POST", "PATCH", "PUT", "DELETE"], () => Promise.resolve(featureOff(requestId))],
  ];
  for (const [ROUTE_RE, methods, handler] of routes) {
    const m = ROUTE_RE.exec(url.pathname);
    if (!m) continue;
    if (!methods.includes(request.method)) return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, m[1]!, requestId);
    if (denied) return denied;
    return handler(m);
  }

  return errorResponse("not_found", `Route not found: ${url.pathname}`, 404, requestId);
}

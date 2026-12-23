import type { PhotosHealth } from "@saas/contracts/photos";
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
  handleLibraryMember,
  handleLibraryMembers,
  handleUpload,
  LIBRARY_MEMBER_RE,
  LIBRARY_MEMBERS_RE,
  TENANT_CURRENT_RE,
  TENANTS_RE,
} from "./library.js";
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
import { handleLink, handleLinks, LINK_RE, LINK_RENEW_RE, LINKS_RE } from "./shared-links.js";
import { handleTimeline, handleTimelineBucket, TIMELINE_BUCKET_RE, TIMELINE_RE } from "./timeline.js";
import { handleInspect, INSPECT_RE } from "./inspect.js";
import { handleJobs, handleRetry, JOBS_RE, JOBS_RETRY_RE } from "./jobs.js";
import { CHANGES_RE, CHECK_RE, CURSORS_RE, VIEW_RE, handleChanges, handleCheck, handleCursors, handleView } from "./feed.js";

const HEALTH_RE = /^\/v1\/organizations\/([^/]+)\/photos\/health$/;

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = requestIdOf(request);

  if (url.pathname === "/health") {
    return successResponse({ service: "photos-worker", environment: env.ENVIRONMENT }, requestId);
  }

  // Someone with a shared link: no actor, and none is looked at.
  if (url.pathname.startsWith("/v1/public/")) {
    return (await visit(request, env, url.pathname, requestId)) ?? errorResponse("not_found", "Route not found", 404, requestId);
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
    [ASSETS_RE, ["POST"], (m) => handleUpload(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [BUCKETS_RE, ["GET"], (m) => handleBuckets(env, m[1]!, m[2]!, actor.id, requestId)],
    [BUCKET_RE, ["GET"], (m) => handleBucket(request, env, m[1]!, m[2]!, m[3]!, actor.id, requestId)],
    [ASSET_RE, ["GET"], (m) => handleAsset(request, env, m[1]!, m[2]!, m[3], actor.id, requestId)],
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
    [LINK_RENEW_RE, ["POST"], (m) => handleLink(request, env, m[1]!, m[2]!, true, actor.id, requestId)],
    [INSPECT_RE, ["POST"], () => handleInspect(request, env, requestId)],
    [JOBS_RE, ["GET"], (m) => handleJobs(request, env, m[1]!, actor.id, requestId)],
    [JOBS_RETRY_RE, ["POST"], (m) => handleRetry(request, env, m[1]!, actor.id, requestId)],
    [CHANGES_RE, ["GET"], (m) => handleChanges(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [VIEW_RE, ["GET"], (m) => handleView(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [CHECK_RE, ["POST"], (m) => handleCheck(request, env, m[1]!, m[2]!, actor.id, requestId)],
    [CURSORS_RE, ["GET", "PUT", "DELETE"], (m) => handleCursors(request, env, m[1]!, actor.id, requestId)],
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

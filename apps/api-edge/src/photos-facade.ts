import { uploadLimit } from "@saas/contracts/resumable";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit.js";
import { resolveActor } from "./resolve-actor.js";

// The photos and storage surfaces (design §2.1, §2.2): photos-worker owns
// /photos/…, storage-hub-worker owns /storage/…. Both are reached only
// through this facade, which authenticates and forwards the actor.
const PHOTOS_RE = /^\/v1\/organizations\/[^/]+\/photos(?:\/.*)?$/;
/** Each photo it asks about costs a request to every provider that has it. */
const PROVE_RE = /^\/v1\/organizations\/[^/]+\/photos\/assets(?::|%3a)prove$/i;
const STORAGE_RE = /^\/v1\/organizations\/[^/]+\/storage(?:\/.*)?$/;
// Virtual Immich servers (PX-17): immich-gateway-worker owns them.
const IMMICH_RE = /^\/v1\/organizations\/[^/]+\/immich-servers(?:\/.*)?$/;

// A shared link's visitors (photos-api design §2): no session, so no actor.
const SHARE_RE = /^\/v1\/public\/photos\/shares\/[^/]+(?:\/.*)?$/;
const SHARE_HEADERS = ["content-type", "range", "x-share-pass", "x-pixelroll-filename", "x-pixelroll-taken-at"];

// What an upload says about its file (photos-api design §2), and a player's ranges.
const FORWARDED_HEADERS = [
  "content-type", "traceparent", "idempotency-key", "range",
  // Which page a large upload comes from: some storage lets in only the page named.
  "origin",
  "x-pixelroll-filename", "x-pixelroll-taken-at", "x-pixelroll-device-id", "x-pixelroll-device-asset-id", "x-pixelroll-favourite", "x-pixelroll-live-video", "x-pixelroll-folder", "x-pixelroll-visibility", "x-pixelroll-encryption",
  // An edited picture (PXE-2): the edit, and the one it goes on from.
  "x-pixelroll-edit", "x-pixelroll-edit-revision",
  // The resumable-upload draft (large-uploads design §2).
  "upload-complete", "upload-offset", "upload-length", "upload-draft-interop-version", "repr-digest", "content-encoding",
];
const ALLOWED_METHODS = ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"];

export function isPhotosRoute(pathname: string): boolean {
  return PHOTOS_RE.test(pathname) || STORAGE_RE.test(pathname) || IMMICH_RE.test(pathname);
}

export async function handlePhotosRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  if (!ALLOWED_METHODS.includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  const toStorage = STORAGE_RE.test(pathname);
  const toImmich = IMMICH_RE.test(pathname);
  const service = toImmich ? env.IMMICH_GATEWAY_WORKER : toStorage ? env.STORAGE_HUB_WORKER : env.PHOTOS_WORKER;
  const label = toImmich ? "Immich" : toStorage ? "Storage" : "Photos";

  return replayOrExecute(request, requestId, env, toStorage ? "storage" : PROVE_RE.test(pathname) ? "photos-prove" : "photos", async () => {
    if (!service) {
      return errorResponse("internal_error", `${label} service unavailable`, 503, requestId);
    }
    const sessionResult = await resolveActor(request, env, requestId);
    if ("error" in sessionResult) return sessionResult.error;

    const headers = new Headers();
    headers.set("x-request-id", requestId);
    headers.set("x-actor-subject-id", sessionResult.subjectId);
    headers.set("x-actor-subject-type", sessionResult.subjectType);
    headers.set("x-actor-email", sessionResult.email);
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const url = new URL(request.url);
    const target = new URL(pathname + url.search, toImmich ? "https://immich-gateway.internal" : toStorage ? "https://storage-hub.internal" : "https://photos.internal");
    const init: RequestInit = { method: request.method, headers };
    if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "DELETE") init.body = request.body;

    try {
      const downstream = await service.fetch(target.toString(), init);
      return new Response(downstream.body, { status: downstream.status, headers: downstream.headers });
    } catch {
      return errorResponse("internal_error", `${label} service unavailable`, 503, requestId);
    }
  });
}

const UPLOAD_TARGET_RE = /^\/v1\/organizations\/[^/]+\/photos\/(?:libraries\/[^/]+\/assets|uploads\/[^/]+)$/;

/**
 * How a client finds out that it may send a file in pieces, and how large they
 * may be: `OPTIONS` on where files go. A browser's preflight is something else,
 * and is answered before this.
 */
export function uploadOptions(request: Request, pathname: string): Response | null {
  if (request.method !== "OPTIONS" || request.headers.has("access-control-request-method") || !UPLOAD_TARGET_RE.test(pathname)) return null;
  return new Response(null, { status: 204, headers: { "upload-limit": uploadLimit(), "accept-patch": "application/partial-upload" } });
}

export function isShareRoute(pathname: string): boolean {
  return SHARE_RE.test(pathname);
}

/**
 * Passes a visitor's request to photos-worker, which checks the link. Whatever
 * the caller says about who they are is left behind, and requests are limited
 * by address (rate-limit.ts, family `share`).
 */
export async function handleShareRoute(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const limited = await enforceRateLimit(request, requestId, env, "share");
  if (limited.kind === "denied") return limited.response;
  if (!env.PHOTOS_WORKER) return errorResponse("internal_error", "Photos service unavailable", 503, requestId);
  const headers = new Headers({ "x-request-id": requestId });
  for (const name of SHARE_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const init: RequestInit = { method: request.method, headers };
  if (request.method === "POST") init.body = request.body;
  try {
    const res = await env.PHOTOS_WORKER.fetch(new URL(pathname + new URL(request.url).search, "https://photos.internal").toString(), init);
    return mergeRateLimitHeaders(new Response(res.body, { status: res.status, headers: res.headers }), limited.headers);
  } catch {
    return errorResponse("internal_error", "Photos service unavailable", 503, requestId);
  }
}

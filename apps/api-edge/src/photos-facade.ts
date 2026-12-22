import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";

// The photos and storage surfaces (design §2.1, §2.2): photos-worker owns
// /photos/…, storage-hub-worker owns /storage/…. Both are reached only
// through this facade, which authenticates and forwards the actor.
const PHOTOS_RE = /^\/v1\/organizations\/[^/]+\/photos(?:\/.*)?$/;
const STORAGE_RE = /^\/v1\/organizations\/[^/]+\/storage(?:\/.*)?$/;
// PX1 spike routes: answered only where PHOTOS_SPIKE is "true" (stage).
const SPIKE_RE = /^\/v1\/organizations\/[^/]+\/(?:photos|storage)\/spike(?:\/.*)?$/;

const FORWARDED_HEADERS = ["content-type", "traceparent", "idempotency-key"];
const ALLOWED_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"];

export function isPhotosRoute(pathname: string): boolean {
  return PHOTOS_RE.test(pathname) || STORAGE_RE.test(pathname);
}

export function isSpikeRoute(pathname: string): boolean {
  return SPIKE_RE.test(pathname);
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
  if (isSpikeRoute(pathname) && env.PHOTOS_SPIKE !== "true") {
    return errorResponse("not_found", `Route not found: ${pathname}`, 404, requestId);
  }

  const toStorage = STORAGE_RE.test(pathname);
  const service = toStorage ? env.STORAGE_HUB_WORKER : env.PHOTOS_WORKER;
  const label = toStorage ? "Storage" : "Photos";

  return replayOrExecute(request, requestId, env, toStorage ? "storage" : "photos", async () => {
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
    const target = new URL(pathname + url.search, toStorage ? "https://storage-hub.internal" : "https://photos.internal");
    const init: RequestInit = { method: request.method, headers };
    if (request.method !== "GET" && request.method !== "DELETE") init.body = request.body;

    try {
      const downstream = await service.fetch(target.toString(), init);
      return new Response(downstream.body, { status: downstream.status, headers: downstream.headers });
    } catch {
      return errorResponse("internal_error", `${label} service unavailable`, 503, requestId);
    }
  });
}

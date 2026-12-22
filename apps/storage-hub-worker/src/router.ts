import type { Env } from "./env.js";
import { errorResponse, requestIdOf, successResponse } from "./http.js";
import { handleSpikeCorrupt, handleSpikeRead, handleSpikeScrub, handleSpikeWrite, spikeAdapters } from "./spike.js";

const HEALTH_RE = /^\/v1\/organizations\/([^/]+)\/storage\/health$/;
const SPIKE_COPIES_RE = /^\/v1\/organizations\/[^/]+\/storage\/spike\/copies(?:\/([A-Za-z0-9_-]{1,4096})(?::(scrub|corrupt))?)?$/;

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = requestIdOf(request);

  if (url.pathname === "/health") {
    return successResponse({ service: "storage-hub-worker", environment: env.ENVIRONMENT }, requestId);
  }

  // Reached only through service bindings: api-edge sets the actor, and
  // photos-worker identifies itself as an internal caller.
  if (!request.headers.get("x-actor-subject-id") && !request.headers.get("x-internal-actor")) {
    return errorResponse("unauthenticated", "Missing actor", 401, requestId);
  }

  if (HEALTH_RE.test(url.pathname)) {
    if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    // No connections exist until PX3; the spike reports the shape it will fill.
    return successResponse(
      {
        service: "storage-hub-worker",
        environment: env.ENVIRONMENT,
        status: "ok",
        connections: { total: 0, tripped: 0, spike: spikeAdapters(env).map((a) => ({ provider: a.provider, label: a.label })) },
        replicas: { underReplicated: 0, lastCopy: 0 },
      },
      requestId,
    );
  }

  const spike = SPIKE_COPIES_RE.exec(url.pathname);
  if (spike) {
    if (!spike[1] && request.method === "POST") return handleSpikeWrite(request, env, requestId);
    if (spike[1] && !spike[2] && request.method === "GET") return handleSpikeRead(spike[1], env, requestId);
    if (spike[1] && spike[2] === "scrub" && request.method === "POST") {
      return handleSpikeScrub(spike[1], url.searchParams.get("deep") === "1", env, requestId);
    }
    if (spike[1] && spike[2] === "corrupt" && request.method === "POST") {
      return handleSpikeCorrupt(spike[1], await request.json().catch(() => null), env, requestId);
    }
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  return errorResponse("not_found", `Route not found: ${url.pathname}`, 404, requestId);
}

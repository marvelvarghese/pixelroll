import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { enforceRateLimit } from "./rate-limit.js";

// What a home agent calls (home-agent design §2): no session, only the agent's
// own token, which storage-hub-worker checks. Of who the caller says to be
// nothing else is passed on.
//
//   POST /v1/agents:pair                a one-time code for a token
//   GET  /v1/agents/channel             the agent's WebSocket
//   GET, PUT /v1/agents/streams/{id}    bytes that belong to a piece of work
//   DELETE /v1/agents/self              the agent gives its token back
//   …    /v1/agents/media-jobs…         videos to work on (photos-worker, media-jobs.ts)
//
// The last are photos-worker's own internal routes for one tenant. Which tenant
// is never the agent's to say: storage-hub-worker is asked whose token it is,
// each time, and photos-worker asks again before it writes and while it reads out
// an original, so that a revoked agent is refused in the middle of a video too.

const AGENT_RE = /^\/v1\/agents(?::pair|\/(?:channel|self|streams\/[0-9a-f-]{36}))$/;
const MEDIA_RE = /^\/v1\/agents\/(media-jobs(?::claim|\/ast_[0-9A-HJKMNP-TV-Z]{26}(?:\/(?:original|still|playback)|:(?:extend|complete|fail))))$/;
const HEADERS = ["authorization", "content-type", "upgrade", "x-agent-sha256", "x-agent-value"];
const MEDIA_HEADERS = ["content-type", "content-length", "range"];

export function isAgentRoute(pathname: string): boolean {
  return AGENT_RE.test(pathname) || MEDIA_RE.test(pathname);
}

function pick(request: Request, names: string[], more: Record<string, string>): Headers {
  const headers = new Headers(more);
  for (const name of names) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

export async function handleAgentRoute(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  // Guessing a code is limited by address, and an agent by its token.
  const limited = await enforceRateLimit(request, requestId, env, pathname.endsWith(":pair") ? "agent-pair" : "agent");
  if (limited.kind === "denied") return limited.response;
  if (!env.STORAGE_HUB_WORKER) return errorResponse("internal_error", "Storage service unavailable", 503, requestId);
  const media = MEDIA_RE.exec(pathname);
  try {
    if (media) return await mediaJobs(request, env, env.STORAGE_HUB_WORKER, media[1]!, requestId);
    // Answered as it came: a WebSocket cannot be put in another response.
    return await env.STORAGE_HUB_WORKER.fetch(`https://storage-hub.internal${pathname}`, { method: request.method, headers: pick(request, HEADERS, { "x-request-id": requestId }), ...(request.body ? { body: request.body } : {}) });
  } catch {
    return errorResponse("internal_error", "Storage service unavailable", 503, requestId);
  }
}

async function mediaJobs(request: Request, env: Env, hub: Fetcher, rest: string, requestId: string): Promise<Response> {
  if (!env.PHOTOS_WORKER) return errorResponse("internal_error", "Photos service unavailable", 503, requestId);
  const checked = await hub.fetch("https://storage-hub.internal/v1/agents/check", { headers: pick(request, ["authorization"], { "x-request-id": requestId }) });
  if (!checked.ok) return checked;
  const { data } = (await checked.json()) as { data: { tenantId: string; agentId: string } };
  const res = await env.PHOTOS_WORKER.fetch(`https://photos.internal/v1/internal/tenants/${data.tenantId}/${rest}${new URL(request.url).search}`, {
    method: request.method,
    headers: pick(request, MEDIA_HEADERS, { "x-request-id": requestId, "x-internal-actor": "home-agent", "x-agent-id": data.agentId }),
    ...(request.body ? { body: request.body } : {}),
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
}

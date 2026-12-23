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

const AGENT_RE = /^\/v1\/agents(?::pair|\/(?:channel|self|streams\/[0-9a-f-]{36}))$/;
const HEADERS = ["authorization", "content-type", "upgrade", "x-agent-sha256", "x-agent-value"];

export function isAgentRoute(pathname: string): boolean {
  return AGENT_RE.test(pathname);
}

export async function handleAgentRoute(request: Request, env: Env, requestId: string, pathname: string): Promise<Response> {
  // Guessing a code is limited by address, and an agent by its token.
  const limited = await enforceRateLimit(request, requestId, env, pathname.endsWith(":pair") ? "agent-pair" : "agent");
  if (limited.kind === "denied") return limited.response;
  if (!env.STORAGE_HUB_WORKER) return errorResponse("internal_error", "Storage service unavailable", 503, requestId);
  const headers = new Headers({ "x-request-id": requestId });
  for (const name of HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    // Answered as it came: a WebSocket cannot be put in another response.
    return await env.STORAGE_HUB_WORKER.fetch(`https://storage-hub.internal${pathname}`, { method: request.method, headers, ...(request.body ? { body: request.body } : {}) });
  } catch {
    return errorResponse("internal_error", "Storage service unavailable", 503, requestId);
  }
}

import { contextForTenant } from "@saas/photos-db";
import { agentLink } from "./agent-link.js";
import { agentOf } from "./agents.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";

// A machine-learning server at somebody's home, reached through their agent
// (home-agent design §4, PXG-6). Internal: photos-worker only, for the tenant it
// works for.
//
//   GET  /v1/internal/tenants/{ten}/agents/{agt}           is it there, and can it do this
//   POST /v1/internal/tenants/{ten}/agents/{agt}/predict   the question, as the server takes it
//
// The answer has the server's own status. What stands in the way before it is
// reached reads as a server would say it: 503 for a machine that is away, 401
// for an agent that was revoked, 429 when it is busy.

export const AGENT_ML_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/agents\/(agt_[0-9A-HJKMNP-TV-Z]{26})(\/predict)?$/;
const MAX_QUESTION = 20 * 1024 * 1024;
/** Faces of a crowd, each with its numbers, are a few megabytes. */
const MAX_ANSWER = 16 * 1024 * 1024;
const PREDICT_MS = 170_000;
const STATUS: Record<string, number> = { revoked: 401, busy: 429, invalid: 400 };

export async function handleAgentMl(request: Request, env: Env, m: RegExpExecArray, requestId: string): Promise<Response> {
  const [, tenantId, agentId, predict] = m as unknown as [string, string, string, string | undefined];
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  const agent = ctx && (await agentOf(env, ctx, agentId));
  if (!agent || !env.AGENT_SESSION) return errorResponse("not_found", "No such agent", predict ? 401 : 404, requestId);
  const link = agentLink(env.AGENT_SESSION, agentId);
  if (!predict) {
    const s = await link.status();
    return successResponse({ name: agent.name, online: s.online, ml: s.hello?.ml ?? false }, requestId);
  }
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const question = new Uint8Array(await request.arrayBuffer());
  if (question.byteLength > MAX_QUESTION) return errorResponse("payload_too_large", "Too large", 413, requestId);
  const r = await link.work("ml.predict", {}, { timeoutMs: PREDICT_MS, maxBytes: MAX_ANSWER, body: { stream: question, bytes: question.byteLength, type: request.headers.get("content-type") ?? "" } });
  if (!r.ok) {
    const status = STATUS[r.code] ?? 503;
    return Response.json({ error: { code: r.code } }, { status, headers: status === 429 ? { "retry-after": "5" } : {} });
  }
  const said = Number((r.value as { status?: unknown } | null)?.status);
  if (!("bytes" in r)) return Response.json({ error: { code: "unavailable" } }, { status: 503 });
  if (said === 200) return new Response(r.bytes, { headers: { "content-type": "application/json" } });
  await r.bytes.cancel().catch(() => undefined);
  // A redirect is not followed by anyone, and reads as a server that is not there.
  return Response.json({ error: { code: "refused" } }, { status: said >= 400 && said < 600 ? said : 503 });
}

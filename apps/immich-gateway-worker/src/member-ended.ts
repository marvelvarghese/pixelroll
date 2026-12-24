import { controlScope, resolveTenant } from "@saas/photos-db";
import type { ErasureStep } from "@saas/contracts/deletion";
import { createSqlExecutor } from "@saas/db/d1";
import { endingWorkspace } from "@saas/db/erasure";
import type { Env } from "./env.js";
import { dropHostnames } from "./hostnames.js";
import { errorResponse, successResponse } from "./http.js";

// When a person leaves the workspace, or is about to come back to it (PXK-1).
// What they can do ends by itself: `authenticate` asks membership on every
// request. This is so that nothing of it returns with a new invitation: not
// their phones, app passwords and keys, nor their place on a server for chosen
// people. From membership-worker only, over its binding:
//   POST /v1/internal/organizations/{org}/members/{usr}:ended     safe to repeat
//
// Their name stays with the albums and remarks they left there, and no photo,
// album or library is touched: photos-worker has a route of the same name.

const MEMBER_RE = /^\/v1\/internal\/organizations\/(org_[0-9a-f]{32})\/members\/(usr_[0-9A-Za-z_-]{1,64}):ended$/;

/**
 * From identity-worker, for a workspace that ends with a deleted account (PXN-2):
 *   POST /v1/internal/organizations/{org}:ended     again until it is `done`
 * Only what Cloudflare holds for it is given back here, while it is still known
 * who has it; the rows go with all the others (photos-worker, account-deleted.ts).
 */
const ORG_RE = /^\/v1\/internal\/organizations\/(org_[0-9a-f]{32}):ended$/;

export async function workspaceEnded(request: Request, env: Env, pathname: string, requestId: string, now = new Date()): Promise<Response | null> {
  const m = ORG_RE.exec(pathname);
  if (!m || request.headers.get("x-internal-actor") !== "identity-worker" || request.headers.has("x-actor-subject-id")) return null;
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const org = m[1]!.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  if (!(await endingWorkspace(createSqlExecutor(env.PLATFORM_DB), org, now))) return errorResponse("precondition_failed", "No deleted account says so", 409, requestId);
  const ctx = await resolveTenant(env, m[1]!, "deletion");
  if (ctx && !(await dropHostnames(env, ctx))) return errorResponse("provider_unavailable", "Cloudflare did not take a hostname back", 502, requestId);
  return successResponse({ done: true } satisfies ErasureStep, requestId);
}

/** Null when the route is not this one, or the caller is not the one it is for. The router has seen that it came over a binding. */
export async function memberEnded(request: Request, env: Env, pathname: string, requestId: string): Promise<Response | null> {
  const m = MEMBER_RE.exec(pathname);
  if (!m || request.headers.get("x-internal-actor") !== "membership-worker" || request.headers.has("x-actor-subject-id")) return null;
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const [org, userId] = [m[1]!, m[2]!];
  const ctx = await resolveTenant(env, org, userId);
  if (!ctx) return successResponse({ sessions: 0, appPasswords: 0, apiKeys: 0, servers: 0 }, requestId);
  const c = controlScope(env, ctx);
  const who = { user_id: userId };
  const [sessions, appPasswords, apiKeys, servers] = await Promise.all((["immich_session", "immich_app_password", "immich_api_key", "immich_server_member"] as const).map((t) => c.count(t, who)));
  await c.atomically(
    (["immich_sync_ack", "immich_session_device", "immich_session", "immich_api_key", "immich_app_password", "immich_oauth_code", "immich_server_member"] as const).map((t) => c.deleteStatement(t, who)),
  );
  return successResponse({ sessions, appPasswords, apiKeys, servers }, requestId);
}

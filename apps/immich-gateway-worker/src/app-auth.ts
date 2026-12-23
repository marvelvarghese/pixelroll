import { controlScope, encryptedOf, ensureLibrary, newId, resolveTenant, viewerOf, type ControlScope, type TenantContext } from "@saas/photos-db";
import { hashPassword, newAppPassword, newToken, sha256Hex } from "./immich/auth.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";

// Platform routes behind the console for signing the Immich app in (PX-19):
//   GET|POST /v1/organizations/{org}/immich-servers/{ims}/app-passwords
//   DELETE   /v1/organizations/{org}/immich-servers/{ims}/app-passwords/{iap}
//   POST     /v1/organizations/{org}/immich-servers/{ims}/oauth-codes
// Every workspace member may sign in (PX4); creating an app password or
// approving an OAuth sign-in makes the actor a server member if they are not.

export const APP_PASSWORDS_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})\/app-passwords(?:\/(iap_[0-9A-HJKMNP-TV-Z]{26}))?$/;
export const OAUTH_CODES_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})\/oauth-codes$/;
const APP_REDIRECT_RE = /^app\.immich:\/\/\/oauth-callback$/;
const CODE_TTL_MS = 5 * 60 * 1000;

interface Actor {
  id: string;
  email: string;
}

async function load(env: Env, org: string, serverId: string, actor: Actor, requestId: string) {
  const ctx = await resolveTenant(env, org, actor.id);
  if (!ctx) return { error: errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId) };
  const c = controlScope(env, ctx);
  const server = await c.first<{ id: string; state: string }>("immich_server", { id: serverId, state: { not: "deleted" } });
  if (!server) return { error: errorResponse("not_found", "No such Immich server", 404, requestId) };
  if (!(await c.first("immich_server_member", { server_id: serverId, user_id: actor.id }))) {
    await c.insert("immich_server_member", { server_id: serverId, user_id: actor.id, role: "user" });
  }
  await giveLibrary(env, ctx, c, serverId, actor.id);
  return { ctx, c, server };
}

/** Someone new on a server sees their own photos there: a library of theirs, made if they have none that its apps can read. */
async function giveLibrary(env: Env, ctx: TenantContext, c: ControlScope, serverId: string, userId: string): Promise<void> {
  const now = Date.now();
  await ensureLibrary(env, ctx, { id: newId("lib", now), name: "Photos", now, userId });
  const viewer = await viewerOf(env, ctx, userId);
  const on = new Set((await c.select<{ library_id: string }>("immich_server_library", { server_id: serverId }, { columns: ["library_id"] })).map((r) => r.library_id));
  if ([...viewer.libraries.keys()].some((id) => on.has(id))) return;
  const sealed = await encryptedOf(env, ctx, [...viewer.libraries.keys()]);
  let own = (["owner", "editor"] as const).map((r) => [...viewer.libraries].find(([id, role]) => role === r && !sealed.has(id))?.[0]).find(Boolean);
  if (!own && sealed.size > 0) {
    own = newId("lib", now);
    await c.atomically([c.insertStatement("photos_library", { id: own, name: "Photos", created_at: now }), c.insertStatement("photos_library_member", { library_id: own, user_id: userId, role: "owner" })]);
  }
  if (own) await c.atomically([c.insertManyStatement("immich_server_library", [{ server_id: serverId, library_id: own, as_default: 0 }], { skip: true })]);
}

export async function handleAppPasswords(request: Request, env: Env, org: string, serverId: string, passwordId: string | undefined, actor: Actor, requestId: string): Promise<Response> {
  const l = await load(env, org, serverId, actor, requestId);
  if ("error" in l) return l.error!;
  const { c } = l;
  if (!passwordId && request.method === "GET") {
    const rows = await c.select<{ id: string; label: string; email: string; created_at: number; last_used_at: number | null }>(
      "immich_app_password",
      { server_id: serverId, user_id: actor.id },
      { columns: ["id", "label", "email", "created_at", "last_used_at"], orderBy: [["created_at", "desc"]] },
    );
    return successResponse(
      rows.map((r) => ({ id: r.id, label: r.label, email: r.email, createdAt: new Date(r.created_at).toISOString(), lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null })),
      requestId,
    );
  }
  if (!passwordId && request.method === "POST") {
    if (!actor.email) return errorResponse("validation_failed", "Your account has no email address", 400, requestId);
    const b = ((await request.json().catch(() => null)) ?? {}) as { label?: unknown };
    const label = typeof b.label === "string" && b.label.trim() ? b.label.trim().slice(0, 60) : "Immich app";
    if ((await c.count("immich_app_password", { server_id: serverId, user_id: actor.id })) >= 10) {
      return errorResponse("conflict", "Up to 10 app passwords per server; delete one first", 409, requestId);
    }
    const password = newAppPassword();
    const now = Date.now();
    const id = newId("iap", now);
    await c.insert("immich_app_password", { id, server_id: serverId, user_id: actor.id, email: actor.email.toLowerCase(), label, password_hash: await hashPassword(password), created_at: now });
    // The only time the password is shown.
    return successResponse({ id, label, email: actor.email.toLowerCase(), password, createdAt: new Date(now).toISOString() }, requestId, 201);
  }
  if (passwordId && request.method === "DELETE") {
    const n = await c.delete("immich_app_password", { id: passwordId, server_id: serverId, user_id: actor.id });
    return n ? successResponse({ id: passwordId, deleted: true }, requestId) : errorResponse("not_found", "No such app password", 404, requestId);
  }
  return errorResponse("unsupported", "Method not allowed", 405, requestId);
}

/** The console approved "Login with OAuth": a one-time code for the app. */
export async function handleOAuthCode(request: Request, env: Env, org: string, serverId: string, actor: Actor, requestId: string): Promise<Response> {
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const l = await load(env, org, serverId, actor, requestId);
  if ("error" in l) return l.error!;
  if (l.server.state !== "active") return errorResponse("server_paused", "This server is paused", 409, requestId);
  const b = ((await request.json().catch(() => null)) ?? {}) as { redirectUri?: unknown; state?: unknown; codeChallenge?: unknown };
  const redirectUri = typeof b.redirectUri === "string" ? b.redirectUri : "";
  if (!APP_REDIRECT_RE.test(redirectUri)) return errorResponse("validation_failed", "Unsupported redirect URI", 400, requestId);
  if (!actor.email) return errorResponse("validation_failed", "Your account has no email address", 400, requestId);
  const code = newToken();
  await l.c.insert("immich_oauth_code", {
    code_hash: await sha256Hex(code),
    server_id: serverId,
    user_id: actor.id,
    email: actor.email.toLowerCase(),
    redirect_uri: redirectUri,
    code_challenge: typeof b.codeChallenge === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(b.codeChallenge) ? b.codeChallenge : null,
    expires_at: Date.now() + CODE_TTL_MS,
  });
  const to = new URL(redirectUri);
  to.searchParams.set("code", code);
  if (typeof b.state === "string" && b.state.length <= 200) to.searchParams.set("state", b.state);
  return successResponse({ redirect: to.toString() }, requestId, 201);
}

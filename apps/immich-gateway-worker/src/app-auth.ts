import { newId } from "@saas/photos-db";
import { hashPassword, newAppPassword, newToken, sha256Hex } from "./immich/auth.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { createKey, deleteKey, permissionsOf, type KeyRow } from "./immich/keys.js";
import { giveLibrary, mayUse } from "./server-access.js";
import { openServer, type Asker } from "./servers.js";

// Platform routes behind the console for signing the Immich app in (PX-19):
//   GET|POST /v1/organizations/{org}/immich-servers/{ims}/app-passwords
//   DELETE   /v1/organizations/{org}/immich-servers/{ims}/app-passwords/{iap}
//   POST     /v1/organizations/{org}/immich-servers/{ims}/oauth-codes
//   GET|POST /v1/organizations/{org}/immich-servers/{ims}/api-keys          (PXK-2)
//   DELETE   /v1/organizations/{org}/immich-servers/{ims}/api-keys/{iak}
// Whoever may use the server (server-access.ts) signs in for themselves only.

export const APP_PASSWORDS_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})\/app-passwords(?:\/(iap_[0-9A-HJKMNP-TV-Z]{26}))?$/;
export const OAUTH_CODES_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})\/oauth-codes$/;
export const API_KEYS_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})\/api-keys(?:\/(iak_[0-9A-HJKMNP-TV-Z]{26}))?$/;
const APP_REDIRECT_RE = /^app\.immich:\/\/\/oauth-callback$/;
const CODE_TTL_MS = 5 * 60 * 1000;

interface Actor extends Asker {
  email: string;
}

async function load(env: Env, org: string, serverId: string, actor: Actor, requestId: string) {
  const o = await openServer(env, org, serverId, actor, requestId);
  if (o instanceof Response) return { error: o };
  // A manager sees every server, but signs in only to one they are let on to.
  const may = await mayUse(env, o.ctx, serverId, actor.id, requestId);
  if (!may.ok) return { error: may.unknown ? errorResponse("internal_error", "Membership service unavailable", 503, requestId) : errorResponse("forbidden", "You are not one of the people this server is for", 403, requestId) };
  return { ctx: o.ctx, c: o.c, server: o.row };
}

export async function handleAppPasswords(request: Request, env: Env, org: string, serverId: string, passwordId: string | undefined, actor: Actor, requestId: string): Promise<Response> {
  const l = await load(env, org, serverId, actor, requestId);
  if (l.error) return l.error;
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
    await giveLibrary(env, l.ctx, c, serverId, actor.id);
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
  if (l.error) return l.error;
  if (l.server.state !== "active") return errorResponse("server_paused", "This server is paused", 409, requestId);
  const b = ((await request.json().catch(() => null)) ?? {}) as { redirectUri?: unknown; state?: unknown; codeChallenge?: unknown };
  const redirectUri = typeof b.redirectUri === "string" ? b.redirectUri : "";
  if (!APP_REDIRECT_RE.test(redirectUri)) return errorResponse("validation_failed", "Unsupported redirect URI", 400, requestId);
  if (!actor.email) return errorResponse("validation_failed", "Your account has no email address", 400, requestId);
  await giveLibrary(env, l.ctx, l.c, serverId, actor.id);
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

/** A person's own API keys for a server: for Immich's command line and other tools. */
export async function handleApiKeys(request: Request, env: Env, org: string, serverId: string, keyId: string | undefined, actor: Actor, requestId: string): Promise<Response> {
  const l = await load(env, org, serverId, actor, requestId);
  if (l.error) return l.error;
  const wire = (k: KeyRow) => ({ id: k.id, name: k.name, permissions: JSON.parse(k.permissions) as string[], createdAt: new Date(k.created_at).toISOString() });
  if (keyId) {
    if (request.method !== "DELETE") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    return (await deleteKey(env, l.ctx, l.server, actor.id, keyId, requestId)) ? successResponse({ id: keyId, deleted: true }, requestId) : errorResponse("not_found", "No such API key", 404, requestId);
  }
  if (request.method === "GET") return successResponse((await l.c.select<KeyRow>("immich_api_key", { server_id: serverId, user_id: actor.id }, { orderBy: [["id", "desc"]] })).map(wire), requestId);
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const b = ((await request.json().catch(() => null)) ?? {}) as { name?: unknown; permissions?: unknown };
  const permissions = b.permissions === undefined ? ["all"] : permissionsOf(b.permissions);
  if (!permissions) return errorResponse("validation_failed", "permissions: one or more of Immich's permissions", 400, requestId);
  if (!actor.email) return errorResponse("validation_failed", "Your account has no email address", 400, requestId);
  await giveLibrary(env, l.ctx, l.c, serverId, actor.id);
  // Who the key speaks for, for someone who has not signed the app in.
  await l.c.atomically([l.c.insertManyStatement("immich_user", [{ server_id: serverId, user_id: actor.id, email: actor.email.toLowerCase(), created_at: Date.now() }], { skip: true })]);
  const made = await createKey(env, l.ctx, l.server, actor.id, typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 100) : "API key", permissions, requestId);
  // The only time the key is shown.
  return made ? successResponse({ ...wire(made.row), secret: made.secret }, requestId, 201) : errorResponse("quota_exceeded", "Up to 50 API keys per server; delete one first", 409, requestId);
}

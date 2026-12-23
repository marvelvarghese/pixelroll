import { controlScope, newId, resolveTenant, viewerOf, type TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";

// Virtual Immich servers, the platform surface (immich-server design §2, PX-17):
//   GET|POST        /v1/organizations/{org}/immich-servers
//   GET|PATCH|DELETE /v1/organizations/{org}/immich-servers/{ims}
//   POST            /v1/organizations/{org}/immich-servers/{ims}:pause | :resume
//   GET             /v1/organizations/{org}/immich-servers/{ims}/sessions
//   DELETE          /v1/organizations/{org}/immich-servers/{ims}/sessions/{iss}
// A server holds no photos: delete removes its rows and its name, nothing else.

export const PINNED_IMMICH = "v4.0.1";
export const SERVERS_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers$/;
export const SERVER_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})(?::(pause|resume))?$/;
export const SESSIONS_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})\/sessions(?:\/(iss_[0-9A-HJKMNP-TV-Z]{26}))?$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
const RESERVED = new Set(["api", "www", "admin", "app", "console", "pixelroll", "immich", "static", "assets", "health"]);

export interface ImmichServerWire {
  id: string;
  name: string;
  slug: string;
  url: string;
  state: "active" | "paused";
  appVersion: string;
  libraryIds: string[];
  createdAt: string;
}

interface Row {
  id: string;
  name: string;
  slug: string;
  hostname: string;
  state: "active" | "paused" | "deleted";
  app_major_pinned: string;
  created_at: number;
}

export function serverUrl(env: Env, slug: string): string {
  return `${(env.PUBLIC_GATEWAY_URL ?? "").replace(/\/+$/, "")}/s/${slug}`;
}

export function slugFrom(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

async function wire(env: Env, ctx: TenantContext, r: Row): Promise<ImmichServerWire> {
  const libs = await controlScope(env, ctx).select<{ library_id: string }>("immich_server_library", { server_id: r.id }, { columns: ["library_id"] });
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    url: serverUrl(env, r.slug),
    state: r.state === "paused" ? "paused" : "active",
    appVersion: r.app_major_pinned,
    libraryIds: libs.map((l) => l.library_id),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

async function tenant(env: Env, org: string, actorId: string, requestId: string): Promise<TenantContext | Response> {
  const ctx = await resolveTenant(env, org, actorId);
  return ctx ?? errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
}

export async function handleServers(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const c = controlScope(env, ctx);
  if (request.method === "GET") {
    const rows = await c.select<Row>("immich_server", { state: { not: "deleted" } }, { orderBy: [["created_at", "asc"]] });
    return successResponse(await Promise.all(rows.map((r) => wire(env, ctx, r))), requestId);
  }
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const b = ((await request.json().catch(() => null)) ?? {}) as { name?: unknown; slug?: unknown; libraryIds?: unknown };
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 80) : "";
  if (!name) return errorResponse("validation_failed", "name is required", 400, requestId);
  const slug = typeof b.slug === "string" && b.slug ? b.slug : slugFrom(name);
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) return errorResponse("validation_failed", "slug: 3-40 of a-z, 0-9 and -, starting with a letter or digit", 400, requestId);

  // One server per workspace until the immich-server epic adds more (PX4).
  if ((await c.count("immich_server", { state: { not: "deleted" } })) > 0) {
    return errorResponse("conflict", "This workspace already has an Immich server", 409, requestId);
  }
  // A person puts on a server only libraries they are in.
  // Not one that is encrypted: the Immich apps have no key for it.
  const mine = [...(await viewerOf(env, ctx)).libraries.keys()];
  const sealed = new Set((await c.select<{ library_id: string }>("photos_library_encryption", { library_id: { in: mine } }, { columns: ["library_id"] })).map((r) => r.library_id));
  if (Array.isArray(b.libraryIds) && b.libraryIds.some((id) => sealed.has(String(id)))) return errorResponse("encrypted", "An encrypted library cannot be on an Immich server: its apps could not show the photos", 409, requestId);
  const libs = mine.filter((id) => !sealed.has(id)).map((id) => ({ id }));
  const wanted = Array.isArray(b.libraryIds) && b.libraryIds.length ? (b.libraryIds as unknown[]).map(String) : libs.map((l) => l.id);
  if (wanted.length === 0 || wanted.some((id) => !libs.some((l) => l.id === id))) {
    return errorResponse("library_not_in_workspace", "Pick libraries from this workspace", 400, requestId);
  }

  const now = Date.now();
  const id = newId("ims", now);
  try {
    await c.atomically([
      c.insertStatement("immich_server", {
        id, name, slug, hostname: slug, state: "active", app_major_pinned: PINNED_IMMICH, created_by: actorId, created_at: now, updated_at: now,
      }),
      ...wanted.map((libraryId, i) => c.insertStatement("immich_server_library", { server_id: id, library_id: libraryId, as_default: i === 0 ? 1 : 0 })),
      c.insertStatement("immich_server_member", { server_id: id, user_id: actorId, role: "admin" }),
    ]);
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) return errorResponse("hostname_taken", `“${slug}” is taken; pick another`, 409, requestId);
    throw err;
  }
  const row = (await c.first<Row>("immich_server", { id }))!;
  return successResponse(await wire(env, ctx, row), requestId, 201);
}

export async function handleServer(request: Request, env: Env, org: string, id: string, action: string | undefined, actorId: string, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const c = controlScope(env, ctx);
  const row = await c.first<Row>("immich_server", { id, state: { not: "deleted" } });
  if (!row) return errorResponse("not_found", "No such Immich server", 404, requestId);
  const now = Date.now();

  if (action) {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    await c.update("immich_server", { id }, { state: action === "pause" ? "paused" : "active", updated_at: now });
    return successResponse(await wire(env, ctx, (await c.first<Row>("immich_server", { id }))!), requestId);
  }
  if (request.method === "GET") return successResponse(await wire(env, ctx, row), requestId);
  if (request.method === "PATCH") {
    const b = ((await request.json().catch(() => null)) ?? {}) as { name?: unknown };
    if (typeof b.name !== "string" || !b.name.trim()) return errorResponse("validation_failed", "name is required", 400, requestId);
    await c.update("immich_server", { id }, { name: b.name.trim().slice(0, 80), updated_at: now });
    return successResponse(await wire(env, ctx, (await c.first<Row>("immich_server", { id }))!), requestId);
  }
  if (request.method === "DELETE") {
    // Rows and the name only; assets, albums, replicas and libraries stay.
    await c.atomically([
      c.deleteStatement("immich_session", { server_id: id }),
      c.deleteStatement("immich_api_key", { server_id: id }),
      c.deleteStatement("immich_server_member", { server_id: id }),
      c.deleteStatement("immich_server_library", { server_id: id }),
      c.updateStatement("immich_server", { id }, { state: "deleted", updated_at: now }),
    ]);
    return successResponse({ id, state: "deleted" }, requestId);
  }
  return errorResponse("unsupported", "Method not allowed", 405, requestId);
}

export async function handleSessions(request: Request, env: Env, org: string, id: string, sessionId: string | undefined, actorId: string, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const c = controlScope(env, ctx);
  if (!(await c.first("immich_server", { id, state: { not: "deleted" } }))) return errorResponse("not_found", "No such Immich server", 404, requestId);
  if (!sessionId && request.method === "GET") {
    const rows = await c.select<{ id: string; user_id: string; device_type: string | null; last_seen_at: number; created_at: number }>(
      "immich_session",
      { server_id: id },
      { columns: ["id", "user_id", "device_type", "last_seen_at", "created_at"], orderBy: [["last_seen_at", "desc"]] },
    );
    return successResponse(
      rows.map((r) => ({ id: r.id, userId: r.user_id, deviceType: r.device_type, lastSeenAt: new Date(r.last_seen_at).toISOString(), createdAt: new Date(r.created_at).toISOString() })),
      requestId,
    );
  }
  if (sessionId && request.method === "DELETE") {
    const n = await c.delete("immich_session", { server_id: id, id: sessionId });
    return n ? successResponse({ id: sessionId, revoked: true }, requestId) : errorResponse("not_found", "No such session", 404, requestId);
  }
  return errorResponse("unsupported", "Method not allowed", 405, requestId);
}

import { controlScope, encryptedOf, ensureLibrary, newId, resolveTenant, viewerOf, type ControlScope, type Scalar, type TenantContext } from "@saas/photos-db";
import { standingOf } from "./access.js";
import type { Env } from "./env.js";
import { audit } from "./events.js";
import { dropHostname, hostnameFor, hostnamesConfig, type HostnameWire } from "./hostnames.js";
import { errorResponse, successResponse } from "./http.js";
import { endSessions } from "./immich/auth.js";
import { forEveryone, signOut } from "./server-access.js";
import { PINNED } from "./immich/versions.js";

// Virtual Immich servers, the platform surface (immich-server design §2; PX-17, PXK-1):
//   GET|POST         /v1/organizations/{org}/immich-servers
//   GET|PATCH|DELETE /v1/organizations/{org}/immich-servers/{ims}
//   POST             /v1/organizations/{org}/immich-servers/{ims}:pause | :resume
//   GET              /v1/organizations/{org}/immich-servers/{ims}/sessions
//   DELETE           /v1/organizations/{org}/immich-servers/{ims}/sessions/{iss}
//
// The workspace's owners and admins make and change servers. Everyone else is
// shown the ones they may sign in to, and told there is no other. A server
// holds no photos: delete removes its rows and its name, nothing else.

export const PINNED_IMMICH = `v${PINNED.major}.${PINNED.minor}.${PINNED.patch}`;
export const SERVERS_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers$/;
export const SERVER_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})(?::(pause|resume))?$/;
export const SESSIONS_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})\/sessions(?:\/(iss_[0-9A-HJKMNP-TV-Z]{26}))?$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
const RESERVED = new Set(["api", "www", "admin", "app", "console", "pixelroll", "immich", "static", "assets", "health"]);
const LIBRARY_ID_RE = /^lib_[0-9A-HJKMNP-TV-Z]{26}$/;
const USER_ID_RE = /^usr_[0-9A-Za-z_-]{1,64}$/;
export const MAX_SERVERS = 20;
const MAX_LIBRARIES = 100;
const MAX_MEMBERS = 100;

export interface ImmichServerWire {
  id: string;
  name: string;
  slug: string;
  url: string;
  state: "active" | "paused";
  appVersion: string;
  /** Who may sign in: everyone in the workspace, or `members`. */
  access: "everyone" | "members";
  libraryIds: string[];
  /** The same libraries; a name only for those the asker is in. */
  libraries: { id: string; name: string | null }[];
  /** A domain of its owner's, where there is one; for those who may change it. */
  customHostname?: HostnameWire | null;
  /** Whether one can be added here at all. */
  customHostnames: boolean;
  /** The asker is one of its people. */
  canSignIn: boolean;
  /** The asker may change this server. */
  canManage: boolean;
  createdAt: string;
  /** For those who may change it. */
  members?: ServerMemberWire[];
  devices?: number;
}

export interface ServerMemberWire {
  userId: string;
  role: "admin" | "user";
  /** Chosen for the server; false for someone who signed in because everyone may. */
  chosen: boolean;
  /** Known once they have signed in. */
  email: string | null;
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

/** Who is asking, and what they are in the workspace. */
export interface Asker {
  id: string;
  type: string;
  manager: boolean;
}

/** Where the app finds a server: at its owner's domain, else under ours, else by a path. */
export function serverUrl(env: Env, slug: string, own?: HostnameWire | null): string {
  if (own?.state === "active") return `https://${own.hostname}`;
  if (env.SERVERS_DOMAIN) return `https://${slug}.${env.SERVERS_DOMAIN}`;
  return `${(env.PUBLIC_GATEWAY_URL ?? "").replace(/\/+$/, "")}/s/${slug}`;
}

export function slugFrom(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

async function wire(env: Env, ctx: TenantContext, r: Row, asker: Asker): Promise<ImmichServerWire> {
  const c = controlScope(env, ctx);
  const at = { server_id: r.id };
  const [libs, everyone, viewer, chosen, known, devices, own] = await Promise.all([
    c.select<{ library_id: string }>("immich_server_library", at, { columns: ["library_id"], orderBy: [["as_default", "desc"], ["library_id", "asc"]] }),
    forEveryone(c, r.id),
    viewerOf(env, ctx),
    asker.manager ? c.select<{ user_id: string; role: "admin" | "user" }>("immich_server_member", at, { orderBy: [["user_id", "asc"]] }) : [],
    asker.manager ? c.select<{ user_id: string; email: string }>("immich_user", at, { columns: ["user_id", "email"], orderBy: [["user_id", "asc"]] }) : [],
    asker.manager ? c.count("immich_session", at) : 0,
    hostnameFor(env, c, r.id),
  ]);
  const ids = libs.map((l) => l.library_id);
  const names = new Map((await c.select<{ id: string; name: string }>("photos_library", { id: { in: ids.filter((id) => viewer.libraries.has(id)) } }, { columns: ["id", "name"] })).map((l) => [l.id, l.name]));
  const emails = new Map(known.map((k) => [k.user_id, k.email]));
  const members: ServerMemberWire[] = [
    ...chosen.map((m) => ({ userId: m.user_id, role: m.role, chosen: true, email: emails.get(m.user_id) ?? null })),
    ...(everyone ? known.filter((k) => !chosen.some((m) => m.user_id === k.user_id)).map((k) => ({ userId: k.user_id, role: "user" as const, chosen: false, email: k.email })) : []),
  ];
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    url: serverUrl(env, r.slug, own),
    state: r.state === "paused" ? "paused" : "active",
    // What this gateway speaks now, not what it did when the server was made.
    appVersion: PINNED_IMMICH,
    access: everyone ? "everyone" : "members",
    libraryIds: ids,
    libraries: ids.map((id) => ({ id, name: names.get(id) ?? null })),
    customHostnames: hostnamesConfig(env) !== null,
    // Whoever is not a manager was shown it because they are.
    canSignIn: everyone || !asker.manager || chosen.some((m) => m.user_id === asker.id),
    canManage: asker.manager,
    createdAt: new Date(r.created_at).toISOString(),
    ...(asker.manager ? { members, devices, customHostname: own } : {}),
  };
}

async function tenant(env: Env, org: string, actorId: string, requestId: string): Promise<TenantContext | Response> {
  const ctx = await resolveTenant(env, org, actorId);
  return ctx ?? errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
}

const forbidden = (requestId: string) => errorResponse("forbidden", "Only an owner or admin of the workspace can change its Immich servers", 403, requestId);

/** The servers this person may use, of these; all of them for a manager. */
async function visible(c: ControlScope, rows: Row[], asker: Asker): Promise<Row[]> {
  if (asker.manager || rows.length === 0) return rows;
  const ids = { in: rows.map((r) => r.id) };
  const [closed, mine] = await Promise.all([
    c.select<{ server_id: string }>("immich_server_access", { server_id: ids, everyone: 0 }, { columns: ["server_id"] }),
    c.select<{ server_id: string }>("immich_server_member", { server_id: ids, user_id: asker.id }, { columns: ["server_id"] }),
  ]);
  return rows.filter((r) => !closed.some((x) => x.server_id === r.id) || mine.some((x) => x.server_id === r.id));
}

/** A server, for someone who may know of it. */
export async function openServer(env: Env, org: string, id: string, asker: Asker, requestId: string): Promise<{ ctx: TenantContext; c: ControlScope; row: Row } | Response> {
  const ctx = await tenant(env, org, asker.id, requestId);
  if (ctx instanceof Response) return ctx;
  const c = controlScope(env, ctx);
  const row = await c.first<Row>("immich_server", { id, state: { not: "deleted" } });
  if (!row || (await visible(c, [row], asker)).length === 0) return errorResponse("not_found", "No such Immich server", 404, requestId);
  return { ctx, c, row };
}

interface Choices {
  name?: string;
  libraryIds?: string[];
  everyone?: boolean;
  members?: { userId: string; role: "admin" | "user" }[];
}

const bodyOf = async (request: Request): Promise<Record<string, unknown>> => {
  const b: unknown = await request.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
};

/** Of these libraries, those whose photos an Immich app can show. */
async function unencrypted(env: Env, ctx: TenantContext, ids: string[]): Promise<string[]> {
  const sealed = await encryptedOf(env, ctx, ids);
  return ids.filter((id) => !sealed.has(id));
}

/** What a request asks for, checked. `had` is what the server has now: libraries on it stay allowed, whoever put them there. */
async function choices(env: Env, ctx: TenantContext, b: Record<string, unknown>, had: { libraryIds: string[]; memberIds: string[] }, requestId: string): Promise<Choices | Response> {
  const bad = (what: string) => errorResponse("validation_failed", what, 400, requestId);
  const out: Choices = {};
  if (b.name !== undefined) {
    const name = typeof b.name === "string" ? b.name.trim().slice(0, 80) : "";
    if (!name) return bad("name is required");
    out.name = name;
  }
  if (b.access !== undefined) {
    if (b.access !== "everyone" && b.access !== "members") return bad("access: everyone or members");
    out.everyone = b.access === "everyone";
  }
  if (b.libraryIds !== undefined) {
    const given = b.libraryIds;
    if (!Array.isArray(given) || given.length < 1 || given.length > MAX_LIBRARIES || !given.every((x) => typeof x === "string" && LIBRARY_ID_RE.test(x))) return bad(`libraryIds: 1 to ${MAX_LIBRARIES} library ids`);
    // A person puts on a server only libraries they are in.
    const mine = (await viewerOf(env, ctx)).libraries;
    const ids = [...new Set(given as string[])];
    if (ids.some((id) => !mine.has(id) && !had.libraryIds.includes(id))) return errorResponse("library_not_in_workspace", "Pick libraries you are in", 400, requestId);
    if ((await unencrypted(env, ctx, ids)).length < ids.length) return errorResponse("encrypted", "An encrypted library cannot be on an Immich server: its apps could not show the photos", 409, requestId);
    out.libraryIds = ids;
  }
  if (b.members !== undefined) {
    const given = b.members;
    const ok = (m: unknown): m is { userId: string; role?: "admin" | "user" } => {
      const x = m as { userId?: unknown; role?: unknown } | null;
      return typeof x === "object" && x !== null && typeof x.userId === "string" && USER_ID_RE.test(x.userId) && (x.role === undefined || x.role === "admin" || x.role === "user");
    };
    if (!Array.isArray(given) || given.length > MAX_MEMBERS || !given.every(ok)) return bad(`members: up to ${MAX_MEMBERS} of {userId, role: admin or user}`);
    const members = [...new Map(given.map((m) => [m.userId, { userId: m.userId, role: m.role ?? ("user" as const) }])).values()];
    const standings = await Promise.all(members.filter((m) => !had.memberIds.includes(m.userId)).map((m) => standingOf(env.MEMBERSHIP_WORKER, { id: m.userId, type: "user" }, ctx.orgId, requestId)));
    if (standings.includes("unknown")) return errorResponse("internal_error", "Membership service unavailable", 503, requestId);
    if (standings.includes("none")) return errorResponse("not_found", "No such person in this workspace", 404, requestId);
    out.members = members;
  }
  return out;
}

const libraryRows = (serverId: string, ids: string[]): Record<string, Scalar>[] => ids.map((library_id, i) => ({ server_id: serverId, library_id, as_default: i === 0 ? 1 : 0 }));
const memberRows = (serverId: string, members: NonNullable<Choices["members"]>): Record<string, Scalar>[] => members.map((m) => ({ server_id: serverId, user_id: m.userId, role: m.role }));

export async function handleServers(request: Request, env: Env, org: string, asker: Asker, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, asker.id, requestId);
  if (ctx instanceof Response) return ctx;
  const c = controlScope(env, ctx);
  if (request.method === "GET") {
    const rows = await visible(c, await c.select<Row>("immich_server", { state: { not: "deleted" } }, { orderBy: [["created_at", "asc"]] }), asker);
    return successResponse(await Promise.all(rows.map((r) => wire(env, ctx, r, asker))), requestId);
  }
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (!asker.manager) return forbidden(requestId);
  const b = await bodyOf(request);
  const chosen = await choices(env, ctx, { ...b, name: b.name ?? "" }, { libraryIds: [], memberIds: [asker.id] }, requestId);
  if (chosen instanceof Response) return chosen;
  const slug = typeof b.slug === "string" && b.slug ? b.slug : slugFrom(chosen.name!);
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) return errorResponse("validation_failed", "slug: 3-40 of a-z, 0-9 and -, starting with a letter or digit", 400, requestId);
  if ((await c.count("immich_server", { state: { not: "deleted" } })) >= MAX_SERVERS) return errorResponse("quota_exceeded", `A workspace has up to ${MAX_SERVERS} Immich servers; delete one first`, 409, requestId);
  if (!chosen.libraryIds) await ensureLibrary(env, ctx, { id: newId("lib"), name: "Photos", now: Date.now() });
  // Not one that is encrypted: the Immich apps have no key for it.
  const libraryIds = chosen.libraryIds ?? (await unencrypted(env, ctx, [...(await viewerOf(env, ctx)).libraries.keys()])).slice(0, MAX_LIBRARIES);
  if (libraryIds.length === 0) return errorResponse("library_not_in_workspace", "Pick libraries you are in", 400, requestId);

  const now = Date.now();
  const id = newId("ims", now);
  // Whoever makes a server is on it, as its admin.
  const members = [{ userId: asker.id, role: "admin" as const }, ...(chosen.members ?? []).filter((m) => m.userId !== asker.id)];
  try {
    await c.atomically([
      c.insertStatement("immich_server", { id, name: chosen.name!, slug, hostname: slug, state: "active", app_major_pinned: PINNED_IMMICH, created_by: asker.id, created_at: now, updated_at: now }),
      c.insertStatement("immich_server_access", { server_id: id, everyone: (chosen.everyone ?? true) ? 1 : 0, updated_at: now }),
      c.insertManyStatement("immich_server_library", libraryRows(id, libraryIds)),
      c.insertManyStatement("immich_server_member", memberRows(id, members)),
    ]);
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) return errorResponse("hostname_taken", `“${slug}” is taken; pick another`, 409, requestId);
    throw err;
  }
  await audit(env, ctx, "immich.server.created", { id, name: chosen.name! }, `Created the Immich server “${chosen.name!}”`, { actorId: asker.id, requestId, payload: { libraryIds, access: (chosen.everyone ?? true) ? "everyone" : "members" } });
  return successResponse(await wire(env, ctx, (await c.first<Row>("immich_server", { id }))!, asker), requestId, 201);
}

async function change(request: Request, env: Env, ctx: TenantContext, c: ControlScope, row: Row, actorId: string, requestId: string): Promise<Response | null> {
  const at = { server_id: row.id };
  const [libs, had, everyone] = await Promise.all([
    c.select<{ library_id: string }>("immich_server_library", at, { columns: ["library_id"] }),
    c.select<{ user_id: string }>("immich_server_member", at, { columns: ["user_id"] }),
    forEveryone(c, row.id),
  ]);
  const chosen = await choices(env, ctx, await bodyOf(request), { libraryIds: libs.map((l) => l.library_id), memberIds: had.map((m) => m.user_id) }, requestId);
  if (chosen instanceof Response) return chosen;
  if (Object.keys(chosen).length === 0) return errorResponse("validation_failed", "name, libraryIds, access or members", 400, requestId);
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [c.updateStatement("immich_server", { id: row.id }, { ...(chosen.name ? { name: chosen.name } : {}), updated_at: now })];
  if (chosen.libraryIds) stmts.push(c.deleteStatement("immich_server_library", at), c.insertManyStatement("immich_server_library", libraryRows(row.id, chosen.libraryIds)));
  if (chosen.everyone !== undefined) stmts.push(c.upsertStatement("immich_server_access", ["server_id"], { ...at, everyone: chosen.everyone ? 1 : 0, updated_at: now }));
  if (chosen.members) {
    stmts.push(c.deleteStatement("immich_server_member", at));
    if (chosen.members.length) stmts.push(c.insertManyStatement("immich_server_member", memberRows(row.id, chosen.members)));
  }
  // Whoever is no longer let in is signed out for good: a place given back later is a new sign-in.
  if (!(chosen.everyone ?? everyone)) {
    const stay = new Set(chosen.members?.map((m) => m.userId) ?? had.map((m) => m.user_id));
    const users = await c.select<{ user_id: string }>("immich_user", at, { columns: ["user_id"] });
    const known = await c.select<{ user_id: string }>("immich_app_password", at, { columns: ["user_id"] });
    const out = [...new Set([...users, ...known, ...had].map((u) => u.user_id))].filter((u) => !stay.has(u));
    if (out.length) stmts.push(...signOut(c, row.id, out));
  }
  await c.atomically(stmts);
  await audit(env, ctx, "immich.server.updated", { id: row.id, name: chosen.name ?? row.name }, `Changed the Immich server “${chosen.name ?? row.name}”`, {
    actorId, requestId, payload: { changed: Object.keys(chosen).map((k) => (k === "everyone" ? "access" : k)), ...(chosen.libraryIds ? { libraryIds: chosen.libraryIds } : {}), ...(chosen.members ? { memberIds: chosen.members.map((m) => m.userId) } : {}) },
  });
  return null;
}

export async function handleServer(request: Request, env: Env, org: string, id: string, action: string | undefined, asker: Asker, requestId: string): Promise<Response> {
  const o = await openServer(env, org, id, asker, requestId);
  if (o instanceof Response) return o;
  const { ctx, c, row } = o;
  if (!action && request.method === "GET") return successResponse(await wire(env, ctx, row, asker), requestId);
  if (action ? request.method !== "POST" : request.method !== "PATCH" && request.method !== "DELETE") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (!asker.manager) return forbidden(requestId);
  const now = Date.now();
  if (request.method === "DELETE") {
    await dropHostname(env, ctx, id);
    // Rows and the name only; assets, albums, replicas and libraries stay.
    await c.atomically([
      ...signOut(c, id),
      ...(["immich_shared_link", "immich_user", "immich_server_member", "immich_server_library", "immich_server_access"] as const).map((t) => c.deleteStatement(t, { server_id: id })),
      c.updateStatement("immich_server", { id }, { state: "deleted", updated_at: now }),
    ]);
    await audit(env, ctx, "immich.server.deleted", row, `Deleted the Immich server “${row.name}”`, { actorId: asker.id, requestId });
    return successResponse({ id, state: "deleted" }, requestId);
  }
  if (action) {
    const state = action === "pause" ? "paused" : "active";
    if (row.state !== state) {
      await c.update("immich_server", { id }, { state, updated_at: now });
      await audit(env, ctx, action === "pause" ? "immich.server.paused" : "immich.server.resumed", row, `${action === "pause" ? "Paused" : "Resumed"} the Immich server “${row.name}”`, { actorId: asker.id, requestId });
    }
  }
  else {
    const refused = await change(request, env, ctx, c, row, asker.id, requestId);
    if (refused) return refused;
  }
  return successResponse(await wire(env, ctx, (await c.first<Row>("immich_server", { id }))!, asker), requestId);
}

/** A manager sees and ends every device on a server; anyone else, their own. */
export async function handleSessions(request: Request, env: Env, org: string, id: string, sessionId: string | undefined, asker: Asker, requestId: string): Promise<Response> {
  const o = await openServer(env, org, id, asker, requestId);
  if (o instanceof Response) return o;
  const { c } = o;
  const whose = { server_id: id, ...(asker.manager ? {} : { user_id: asker.id }) };
  if (!sessionId && request.method === "GET") {
    const [rows, about, people] = await Promise.all([
      c.select<{ id: string; user_id: string; device_type: string | null; last_seen_at: number; created_at: number }>("immich_session", whose, { columns: ["id", "user_id", "device_type", "last_seen_at", "created_at"], orderBy: [["last_seen_at", "desc"]], limit: 1000 }),
      c.select<{ session_id: string; os: string | null; app_version: string | null; expires_at: number | null }>("immich_session_device", whose, { columns: ["session_id", "os", "app_version", "expires_at"] }),
      c.select<{ user_id: string; email: string }>("immich_user", whose, { columns: ["user_id", "email"] }),
    ]);
    const device = new Map(about.map((d) => [d.session_id, d]));
    const email = new Map(people.map((p) => [p.user_id, p.email]));
    return successResponse(
      rows
        .filter((r) => (device.get(r.id)?.expires_at ?? Infinity) > Date.now())
        .map((r) => ({
          id: r.id, userId: r.user_id, email: email.get(r.user_id) ?? null, deviceType: r.device_type, deviceOs: device.get(r.id)?.os ?? null, appVersion: device.get(r.id)?.app_version ?? null,
          lastSeenAt: new Date(r.last_seen_at).toISOString(), createdAt: new Date(r.created_at).toISOString(),
        })),
      requestId,
    );
  }
  if (sessionId && request.method === "DELETE") {
    const n = await endSessions(env, o.ctx, { ...whose, id: sessionId });
    if (n) await audit(env, o.ctx, "immich.session.revoked", o.row, `Signed a device out of the Immich server “${o.row.name}”`, { actorId: asker.id, requestId, payload: { sessionId } });
    return n ? successResponse({ id: sessionId, revoked: true }, requestId) : errorResponse("not_found", "No such session", 404, requestId);
  }
  return errorResponse("unsupported", "Method not allowed", 405, requestId);
}

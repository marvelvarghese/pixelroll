import { controlScope, encryptedOf, ensureLibrary, newId, viewerOf, type ControlScope, type TenantContext } from "@saas/photos-db";
import { standingOf } from "./access.js";
import type { Env } from "./env.js";

// Who may use a virtual server (PXK-1). A server is for everyone in the
// workspace, or for the people its managers chose. Asked at sign-in and again
// on every request, so that taking someone off a server, or out of the
// workspace, ends what they can do there at once.

/** Is the server for everyone in the workspace? One from before there was a choice is. */
export async function forEveryone(c: ControlScope, serverId: string): Promise<boolean> {
  const row = await c.first<{ everyone: number }>("immich_server_access", { server_id: serverId }, { columns: ["everyone"] });
  return row ? row.everyone === 1 : true;
}

export type MayUse = { ok: true; role: "admin" | "user" } | { ok: false; unknown: boolean };

/** `unknown` when membership did not answer: refuse, but do not sign anyone out over it. */
export async function mayUse(env: Env, ctx: TenantContext, serverId: string, userId: string, requestId: string): Promise<MayUse> {
  const c = controlScope(env, ctx);
  const [everyone, member, standing] = await Promise.all([
    forEveryone(c, serverId),
    c.first<{ role: "admin" | "user" }>("immich_server_member", { server_id: serverId, user_id: userId }, { columns: ["role"] }),
    standingOf(env.MEMBERSHIP_WORKER, { id: userId, type: "user" }, ctx.orgId, requestId),
  ]);
  if (standing === "unknown") return { ok: false, unknown: true };
  if (standing === "none" || (!everyone && !member)) return { ok: false, unknown: false };
  return { ok: true, role: member?.role ?? "user" };
}

/**
 * Someone new on a server sees their own photos there: if they are in none of
 * its libraries, their own is put on it, made if they have none that its apps can
 * read. Nobody else sees more for it, because
 * a library shows itself only to its own members.
 */
export async function giveLibrary(env: Env, ctx: TenantContext, c: ControlScope, serverId: string, userId: string): Promise<void> {
  const now = Date.now();
  await ensureLibrary(env, ctx, { id: newId("lib", now), name: "Photos", now, userId });
  const viewer = await viewerOf(env, ctx, userId);
  const on = new Set((await c.select<{ library_id: string }>("immich_server_library", { server_id: serverId }, { columns: ["library_id"] })).map((r) => r.library_id));
  const sealed = await encryptedOf(env, ctx, [...viewer.libraries.keys()]);
  if ([...viewer.libraries.keys()].some((id) => on.has(id) && !sealed.has(id))) return;
  let own = (["owner", "editor"] as const).map((r) => [...viewer.libraries].find(([id, role]) => role === r && !sealed.has(id))?.[0]).find(Boolean);
  if (!own && sealed.size > 0) {
    own = newId("lib", now);
    await c.atomically([c.insertStatement("photos_library", { id: own, name: "Photos", created_at: now }), c.insertStatement("photos_library_member", { library_id: own, user_id: userId, role: "owner" })]);
  }
  if (own) await c.atomically([c.insertManyStatement("immich_server_library", [{ server_id: serverId, library_id: own, as_default: 0 }], { skip: true })]);
}

/** Statements that end everything these people have on a server: devices, passwords, keys and codes not used yet. */
export function signOut(c: ControlScope, serverId: string, userIds?: string[]): D1PreparedStatement[] {
  const who = { server_id: serverId, ...(userIds ? { user_id: { in: userIds } } : {}) };
  return (["immich_sync_ack", "immich_session", "immich_session_device", "immich_api_key", "immich_app_password", "immich_oauth_code"] as const).map((t) => c.deleteStatement(t, who));
}

import { contextForTenant, controlScope, indexScope, leaveLibrary, listTenantIds, newId, resolveTenant, type IndexScope, type TenantContext } from "@saas/photos-db";
import { orgUuid } from "./access.js";
import { access, change, changes } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { fetchAuthorizationContext } from "./membership-client.js";

// When a person leaves the workspace, or is about to come back to it (PXA-8).
// Their own requests end with their role. What they shared, and what was shared
// with them, is ours to end: otherwise a partner goes on seeing their photos
// with nobody able to stop it, and a new invitation brings all of it back.
//
// From membership-worker only, over its binding:
//   GET  /v1/internal/organizations/{org}/members/{usr}/sharing   what would end, to say before it does
//   POST /v1/internal/organizations/{org}/members/{usr}:ended     ends it; safe to repeat
//
// No photo is deleted: their library, albums and photos stay theirs, and what
// they put in other people's libraries and albums stays there. An album of
// theirs is no longer shared. A library of theirs is, as before: others may have
// put photos of their own in it, and would lose sight of them.

export const MEMBER_RE = /^\/v1\/internal\/organizations\/(org_[0-9a-f]{32})\/members\/(usr_[0-9A-Za-z_-]{1,64})(:ended|\/sharing)$/;
/** People asked about for each tenant in a night. */
const PER_NIGHT = 200;

export interface Ended {
  links: number;
  partners: number;
  /** Other people's that they were in. */
  albums: number;
  libraries: number;
  /** Their own that are no longer shared. */
  ownAlbums: number;
}

/** What a person shares now: what `:ended` ends, and the libraries that stay shared. */
export interface Sharing {
  links: number;
  partners: number;
  ownAlbums: number;
  libraries: { id: string; name: string; people: string[] }[];
}

const NOTHING: Ended = { links: 0, partners: 0, albums: 0, libraries: 0, ownAlbums: 0 };

/** Who is in each album this person owns and shares. */
async function guestsOf(s: IndexScope, userId: string): Promise<{ album_id: string; user_id: string }[]> {
  const own = (await s.select<{ id: string }>("photos_album", { owner_id: userId }, { columns: ["id"] })).map((a) => a.id);
  return own.length ? s.select<{ album_id: string; user_id: string }>("photos_album_member", { album_id: { in: own } }, { columns: ["album_id", "user_id"] }) : [];
}

interface Pair {
  sharer_id: string;
  shared_with_id: string;
}

export async function endMember(env: Env, ctx: TenantContext, userId: string, now = Date.now()): Promise<Ended> {
  const [c, s] = [controlScope(env, ctx), indexScope(env, ctx)];
  // Links first: they are open to anyone.
  const links = (await c.select<{ id: string }>("photos_shared_link", { owner_id: userId }, { columns: ["id"] })).map((l) => l.id);
  if (links.length) {
    await c.atomically([c.deleteStatement("photos_shared_link_asset", { link_id: { in: links } }), c.deleteStatement("photos_shared_link", { owner_id: userId, id: { in: links } })]);
    await s.atomically([changes(s, "shared_link", links.map((id) => `${userId}/${id}`), "delete", now)]);
  }

  const [to, from, albums] = await Promise.all([
    s.select<Pair>("photos_partner", { sharer_id: userId }),
    s.select<Pair>("photos_partner", { shared_with_id: userId }),
    s.select<{ album_id: string }>("photos_album_member", { user_id: userId }, { columns: ["album_id"] }),
  ]);
  const partners = [...to, ...from].map((p) => `${p.sharer_id}/${p.shared_with_id}`);
  if (partners.length) await s.atomically([s.deleteStatement("photos_partner", { sharer_id: userId }), s.deleteStatement("photos_partner", { shared_with_id: userId }), changes(s, "partner", partners, "delete", now)]);
  if (albums.length) {
    const ids = albums.map((a) => a.album_id);
    await s.atomically([
      s.deleteStatement("photos_album_member", { user_id: userId, album_id: { in: ids } }),
      changes(s, "album", ids, "upsert", now),
      changes(s, "access", ids.map((id) => `${userId}/album/${id}`), "delete", now),
    ]);
  }

  // Albums of their own: to stop here is to leave them shared.
  const guests = await guestsOf(s, userId);
  const shared = [...new Set(guests.map((g) => g.album_id))];
  if (shared.length) {
    await s.atomically([
      s.deleteStatement("photos_album_member", { album_id: { in: shared } }),
      changes(s, "album", shared, "upsert", now),
      changes(s, "access", guests.map((g) => `${g.user_id}/album/${g.album_id}`), "delete", now),
    ]);
  }

  const theirs = await c.select<{ library_id: string; role: string }>("photos_library_member", { user_id: userId });
  const guest = theirs.filter((l) => l.role !== "owner").map((l) => l.library_id);
  // In none, but with photos here: from before libraries were private. Without
  // one of their own they would be let back into that library (`ensureLibrary`).
  const early = theirs.length === 0 && (await s.first("photos_asset", { owner_id: userId }, { columns: ["id"] })) !== null;
  for (const libraryId of early ? [""] : guest) {
    const own = newId("lib", now);
    await leaveLibrary(env, ctx, { libraryId, userId, id: own, name: "Photos", now });
    const given = await c.first("photos_library_member", { library_id: own, user_id: userId });
    const told = [...(libraryId ? [access(s, userId, "library", libraryId, "delete", now)] : []), ...(given ? [change(s, "access", `${userId}/library/${own}`, "upsert", now)] : [])];
    if (told.length) await s.atomically(told);
  }
  return { links: links.length, partners: partners.length, albums: albums.length, libraries: guest.length, ownAlbums: shared.length };
}

async function sharingOf(env: Env, ctx: TenantContext, userId: string): Promise<Sharing> {
  const [c, s] = [controlScope(env, ctx), indexScope(env, ctx)];
  const [links, to, from, guests, own] = await Promise.all([
    c.count("photos_shared_link", { owner_id: userId }),
    s.count("photos_partner", { sharer_id: userId }),
    s.count("photos_partner", { shared_with_id: userId }),
    guestsOf(s, userId),
    c.select<{ library_id: string }>("photos_library_member", { user_id: userId, role: "owner" }, { columns: ["library_id"] }),
  ]);
  const ids = { in: own.map((l) => l.library_id) };
  const [names, people] = await Promise.all([c.select<{ id: string; name: string }>("photos_library", { id: ids }, { columns: ["id", "name"] }), c.select<{ library_id: string; user_id: string }>("photos_library_member", { library_id: ids, user_id: { not: userId } }, { columns: ["library_id", "user_id"] })]);
  const libraries = names.map((l) => ({ ...l, people: people.filter((p) => p.library_id === l.id).map((p) => p.user_id) })).filter((l) => l.people.length > 0);
  return { links, partners: to + from, ownAlbums: new Set(guests.map((g) => g.album_id)).size, libraries };
}

/** Null when the route is not one of these, or the caller is not the one it is for. */
export async function memberEnded(request: Request, env: Env, pathname: string, requestId: string): Promise<Response | null> {
  const m = MEMBER_RE.exec(pathname);
  if (!m || request.headers.get("x-internal-actor") !== "membership-worker" || request.headers.has("x-actor-subject-id")) return null;
  const read = m[3] === "/sharing";
  if (request.method !== (read ? "GET" : "POST")) return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const ctx = await resolveTenant(env, m[1]!, m[2]!);
  if (read) return successResponse(ctx ? await sharingOf(env, ctx, m[2]!) : ({ links: 0, partners: 0, ownAlbums: 0, libraries: [] } satisfies Sharing), requestId);
  return successResponse(ctx ? await endMember(env, ctx, m[2]!) : NOTHING, requestId);
}

/**
 * Once a day: people who still share or are shared with, and are not in the
 * workspace, for when membership-worker's call was lost. Nothing brings back
 * what this ends, so it takes a clear answer that their membership is over. A
 * member with no role is not that: they have none for a moment while it is
 * changed, or for longer if that failed half way.
 */
export async function sweepMembers(env: Env, now = Date.now()): Promise<number> {
  if (!env.MEMBERSHIP_WORKER) return 0;
  let ended = 0;
  for (const tenantId of await listTenantIds(env)) {
    const ctx = await contextForTenant(env, tenantId, "cron:members");
    const uuid = ctx && orgUuid(ctx.orgId);
    if (!ctx || !uuid) continue;
    const [c, s] = [controlScope(env, ctx), indexScope(env, ctx)];
    const [links, guests, members, partners] = await Promise.all([
      c.select<{ owner_id: string }>("photos_shared_link", {}, { columns: ["owner_id"] }),
      c.select<{ user_id: string }>("photos_library_member", { role: { not: "owner" } }, { columns: ["user_id"] }),
      s.select<{ user_id: string; album_id: string }>("photos_album_member", {}, { columns: ["user_id", "album_id"] }),
      s.select<Pair>("photos_partner", {}, { columns: ["sharer_id", "shared_with_id"] }),
    ]);
    // Someone whose own albums alone are shared is among these too.
    const owners = members.length ? await s.select<{ owner_id: string }>("photos_album", { id: { in: [...new Set(members.map((r) => r.album_id))] } }, { columns: ["owner_id"] }) : [];
    const people = [...new Set([...links.map((r) => r.owner_id), ...guests.map((r) => r.user_id), ...members.map((r) => r.user_id), ...owners.map((r) => r.owner_id), ...partners.flatMap((r) => [r.sharer_id, r.shared_with_id])])].filter((id) => id.startsWith("usr_"));
    // More than a night's worth: from another place each day, so that everyone's turn comes.
    const from = people.length > PER_NIGHT ? (Math.floor(now / 86_400_000) * PER_NIGHT) % people.length : 0;
    for (const userId of [...people.slice(from), ...people.slice(0, from)].slice(0, PER_NIGHT)) {
      const answer = await fetchAuthorizationContext(env.MEMBERSHIP_WORKER, userId, "user", uuid, `members_${tenantId}_${now}`);
      if (!answer.ok) break;
      const over = answer.member === "removed" || answer.member === "never";
      if (!over || answer.memberships.some((x) => x.scope.orgId === uuid)) continue;
      await endMember(env, ctx, userId, now);
      ended++;
    }
  }
  return ended;
}

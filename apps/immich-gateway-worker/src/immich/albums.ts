import type { PhotoAlbum, PhotoAsset, SharedLink } from "@saas/contracts/photos";
import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { assetIdsOf } from "./assets.js";
import { userIdOf, userUuid, type AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, flag, ImmichError } from "./http.js";
import { nativeJson, nativePages, sending } from "./native.js";
import { knownPeople, personOf, userWire } from "./people.js";
import { on, type ServerRequest } from "./surface.js";
import type { Visitor } from "./visitor.js";

// Albums (PXK-5), on the native ones. Immich names a role for their owner as
// for everyone else; ours are the owner, and the members.

type Role = "owner" | "editor" | "viewer";
const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

/** The albums that have a link; a link is known to its maker, who is the album's owner. */
export async function linked(r: ServerRequest, u: AppUser): Promise<Set<string>> {
  return new Set((await nativeJson<SharedLink[]>(r, u, "/photos/shared-links")).flatMap((l) => l.albumId ?? []));
}

export async function albumWire(r: ServerRequest, u: AppUser, a: PhotoAlbum, links: Set<string>) {
  const known = await knownPeople(r);
  const person = (id: string, role: Role) => ({ user: userWire(id, known.get(id)), role });
  // The owner first, then the one asking, then by name.
  const members = (a.members ?? []).map((m) => person(m.userId, m.role)).sort((x, y) => Number(y.user.id === userUuid(u.userId)) - Number(x.user.id === userUuid(u.userId)) || x.user.name.localeCompare(y.user.name));
  const hasSharedLink = links.has(a.id);
  return {
    id: toImmichId(a.id), albumName: a.name, description: a.description, createdAt: a.createdAt, updatedAt: a.updatedAt,
    albumThumbnailAssetId: a.coverAssetId ? toImmichId(a.coverAssetId) : null, shared: a.shared || hasSharedLink, albumUsers: [person(a.ownerId, "owner"), ...members], hasSharedLink,
    assetCount: a.assetCount, ...(a.from ? { startDate: a.from } : {}), ...(a.to ? { endDate: a.to, lastModifiedAssetTimestamp: a.updatedAt } : {}),
    isActivityEnabled: a.activity, isPinned: false, order: a.order,
  };
}

/** The album a shared link is to, as its visitors see it: nobody on it is named. */
export function visitorAlbum(v: Visitor) {
  const { link, view } = v;
  if (!link.albumId) return undefined;
  return {
    id: toImmichId(link.albumId), albumName: view.title ?? "", description: view.description ?? "", createdAt: link.createdAt, updatedAt: link.createdAt, albumThumbnailAssetId: view.coverAssetId ? toImmichId(view.coverAssetId) : null,
    shared: true, albumUsers: [], hasSharedLink: true, assetCount: view.assetCount, isActivityEnabled: false, isPinned: false, order: "desc",
  };
}

/** An album this person has at least this role in; what they may not do is said with Immich's name for it. */
export async function openAlbum(r: ServerRequest, u: AppUser, permission: string, need: Role = "viewer", uuid: unknown = r.params.id): Promise<PhotoAlbum> {
  const id = typeof uuid === "string" ? fromImmichId(uuid, "alb") : null;
  const a = id && (await nativeJson<PhotoAlbum>(r, u, `/photos/albums/${id}`).catch((err: { status?: number }) => {
    if (err.status === 404) return null;
    throw err;
  }));
  if (!a || RANK[a.role] < RANK[need]) throw new ImmichError(400, `Not found or no ${permission} access`);
  return a;
}

/** A list has no members in it, so an album that is shared is read again for them. */
async function whole(r: ServerRequest, u: AppUser, all: PhotoAlbum[]): Promise<PhotoAlbum[]> {
  const out: PhotoAlbum[] = [];
  for (let i = 0; i < all.length; i += 10) out.push(...(await Promise.all(all.slice(i, i + 10).map((a) => (a.shared ? nativeJson<PhotoAlbum>(r, u, `/photos/albums/${a.id}`) : a)))));
  return out;
}

async function answer(r: ServerRequest, u: AppUser, a: PhotoAlbum) {
  return albumWire(r, u, a, a.role === "owner" ? await linked(r, u) : new Set());
}

on(
  "GET",
  "/albums",
  signedIn(async (r, u) => {
    const q = r.url.searchParams;
    const [asset, owned, shared, id, name] = [q.get("assetId"), flag(q, "isOwned"), flag(q, "isShared"), q.get("id"), q.get("name")];
    const native = asset === null ? null : fromImmichId(asset, "ast");
    if (asset !== null && !native) throw new ImmichError(400, "assetId: an asset id");
    const [list, links] = await Promise.all([nativeJson<PhotoAlbum[]>(r, u, `/photos/albums${native ? `?asset=${native}` : ""}`), linked(r, u)]);
    // Asked about a photo, the other questions are not looked at.
    const wanted = native
      ? list
      : list.filter((a) => (owned === undefined || (a.role === "owner") === owned) && (shared === undefined || (a.shared || links.has(a.id)) === shared) && (id === null || toImmichId(a.id) === id) && (name === null || a.name === name));
    return Promise.all((await whole(r, u, wanted)).map((a) => albumWire(r, u, a, links)));
  }),
);

on(
  "GET",
  "/albums/statistics",
  signedIn(async (r, u) => {
    const [list, links] = await Promise.all([nativeJson<PhotoAlbum[]>(r, u, "/photos/albums"), linked(r, u)]);
    const mine = list.filter((a) => a.role === "owner");
    const open = (a: PhotoAlbum) => a.shared || links.has(a.id);
    return { owned: mine.length, shared: list.filter(open).length, notShared: mine.filter((a) => !open(a)).length };
  }),
);

/** How many photos each person has in an album. */
async function contributions(r: ServerRequest, u: AppUser, a: PhotoAlbum) {
  const n = new Map<string, number>();
  for (const x of await nativePages<PhotoAsset>(r, u, `/photos/albums/${a.id}/assets`)) n.set(x.ownerId, (n.get(x.ownerId) ?? 0) + 1);
  return [...n].sort((x, y) => y[1] - x[1]).map(([id, assetCount]) => ({ userId: userUuid(id), assetCount }));
}

on(
  "GET",
  "/albums/{id}",
  signedIn(async (r, u) => {
    const a = await openAlbum(r, u, "album.read");
    const wire = await answer(r, u, a);
    return wire.shared ? { ...wire, contributorCounts: await contributions(r, u, a) } : wire;
  }, (r, v) => {
    const a = visitorAlbum(v);
    if (a?.id !== r.params.id) throw new ImmichError(400, "Not found or no album.read access");
    return a;
  }),
);

on("GET", "/albums/{id}/contributions", signedIn(async (r, u) => contributions(r, u, await openAlbum(r, u, "album.read"))));

const roleOf = (v: unknown): "editor" | "viewer" => {
  if (v === undefined) return "editor";
  if (v !== "editor" && v !== "viewer") throw new ImmichError(400, "role: editor or viewer");
  return v;
};

/** People to share an album with, checked before anything is done; its owner is on it already. */
async function invited(r: ServerRequest, v: unknown, ownerId: string): Promise<{ id: string; role: "editor" | "viewer" }[]> {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new ImmichError(400, "albumUsers: a list of {userId, role}");
  const out: { id: string; role: "editor" | "viewer" }[] = [];
  for (const x of v as { userId?: unknown; role?: unknown }[]) {
    if (typeof x?.userId === "string" && userIdOf(x.userId) === ownerId) continue;
    out.push({ role: roleOf(x?.role), id: await personOf(r, x?.userId, "Invalid user") });
  }
  return out;
}

const share = (r: ServerRequest, u: AppUser, albumId: string, id: string, role: string) => nativeJson(r, u, `/photos/albums/${albumId}/members/${id}`, sending("PUT", { role }));

on(
  "POST",
  "/albums",
  signedIn(async (r, u) => {
    const b = await bodyOf(r.request);
    if (typeof b.albumName !== "string") throw new ImmichError(400, "albumName is required");
    const people = await invited(r, b.albumUsers, u.userId);
    const assetIds = b.assetIds === undefined ? [] : [...new Set(assetIdsOf(b.assetIds, "assetIds"))];
    const made = await nativeJson<PhotoAlbum>(r, u, "/photos/albums", sending("POST", { name: b.albumName.trim() || "Untitled", description: typeof b.description === "string" ? b.description : "", assetIds: assetIds.slice(0, 500) }));
    for (let i = 500; i < assetIds.length; i += 500) await nativeJson(r, u, `/photos/albums/${made.id}/assets`, sending("POST", { assetIds: assetIds.slice(i, i + 500) }));
    for (const p of people) await share(r, u, made.id, p.id, p.role);
    return albumWire(r, u, people.length || assetIds.length > 500 ? await nativeJson<PhotoAlbum>(r, u, `/photos/albums/${made.id}`) : made, new Set());
  }),
);

on(
  "PATCH",
  "/albums/{id}",
  signedIn(async (r, u) => {
    const a = await openAlbum(r, u, "album.update", "editor");
    // In PixelRoll an album's name and settings are its owner's.
    if (a.role !== "owner") throw new ImmichError(400, "In PixelRoll, only an album's owner can change it");
    const b = await bodyOf(r.request);
    const cover = b.albumThumbnailAssetId === undefined ? undefined : typeof b.albumThumbnailAssetId === "string" ? fromImmichId(b.albumThumbnailAssetId, "ast") : null;
    if (cover === null) throw new ImmichError(400, "Invalid album thumbnail");
    const patch = {
      ...(typeof b.albumName === "string" ? { name: b.albumName } : {}), ...(b.description === undefined ? {} : { description: b.description ?? "" }), ...(cover ? { coverAssetId: cover } : {}),
      ...(typeof b.isActivityEnabled === "boolean" ? { activity: b.isActivityEnabled } : {}), ...(b.order === undefined ? {} : { order: b.order }),
    };
    return answer(r, u, Object.keys(patch).length ? await nativeJson<PhotoAlbum>(r, u, `/photos/albums/${a.id}`, sending("PATCH", patch)) : a);
  }),
);

on("DELETE", "/albums/{id}", signedIn(async (r, u) => void (await nativeJson(r, u, `/photos/albums/${(await openAlbum(r, u, "album.delete", "owner")).id}`, { method: "DELETE" }))));

/** What Immich answers for each id of a list, in its order; the second time one is named it is a duplicate, or gone. */
function each(ids: string[], done: Set<string>, refusal: (id: string) => string, again: string) {
  const seen = new Set<string>();
  return ids.map((id) => {
    const error = seen.has(id) ? again : done.has(id) ? null : refusal(id);
    seen.add(id);
    return { id: toImmichId(id), success: error === null, ...(error ? { error } : {}) };
  });
}

/** Puts photos in an album; answers those that are new to it, and those that are not this person's to share. */
async function add(r: ServerRequest, u: AppUser, albumId: string, ids: string[]): Promise<{ added: Set<string>; refused: Set<string> }> {
  const [added, refused] = [new Set<string>(), new Set<string>()];
  const all = [...new Set(ids)];
  for (let i = 0; i < all.length; i += 500) {
    const n = await nativeJson<{ added: string[]; refused: string[] }>(r, u, `/photos/albums/${albumId}/assets`, sending("POST", { assetIds: all.slice(i, i + 500) }));
    n.added.forEach((x) => added.add(x));
    n.refused.forEach((x) => refused.add(x));
  }
  return { added, refused };
}

on(
  "PUT",
  "/albums/{id}/assets",
  signedIn(async (r, u) => {
    const a = await openAlbum(r, u, "albumAsset.create", "editor");
    const ids = assetIdsOf((await bodyOf(r.request)).ids);
    const { added, refused } = await add(r, u, a.id, ids);
    return each(ids, added, (id) => (refused.has(id) ? "no_permission" : "duplicate"), "duplicate");
  }),
);

on(
  "PUT",
  "/albums/assets",
  signedIn(async (r, u) => {
    const b = await bodyOf(r.request);
    if (!Array.isArray(b.albumIds)) throw new ImmichError(400, "albumIds: a list of album ids");
    const ids = assetIdsOf(b.assetIds, "assetIds");
    let [any, allowed, theirs] = [false, false, false];
    for (const uuid of b.albumIds) {
      const a = await openAlbum(r, u, "albumAsset.create", "editor", uuid).catch((err) => {
        if (err instanceof ImmichError && err.status === 400) return null;
        throw err;
      });
      if (!a || ids.length === 0) continue;
      allowed = true;
      const { added, refused } = await add(r, u, a.id, ids);
      any ||= added.size > 0;
      theirs ||= refused.size < new Set(ids).size;
    }
    return any ? { success: true } : { success: false, error: allowed && theirs ? "duplicate" : "no_permission" };
  }),
);

on(
  "DELETE",
  "/albums/{id}/assets",
  signedIn(async (r, u) => {
    const a = await openAlbum(r, u, "albumAsset.delete", "editor");
    const ids = assetIdsOf((await bodyOf(r.request)).ids);
    const removed = new Set<string>();
    const all = [...new Set(ids)];
    for (let i = 0; i < all.length; i += 500) (await nativeJson<{ removed: string[] }>(r, u, `/photos/albums/${a.id}/assets:remove`, sending("POST", { assetIds: all.slice(i, i + 500) }))).removed.forEach((x) => removed.add(x));
    return each(ids, removed, () => "not_found", "not_found");
  }),
);

on(
  "PUT",
  "/albums/{id}/users",
  signedIn(async (r, u) => {
    const a = await openAlbum(r, u, "album.share", "owner");
    const people = await invited(r, (await bodyOf(r.request)).albumUsers ?? null, a.ownerId);
    // Someone who is on it keeps their role: that is changed at /user/{userId}.
    for (const p of people) if (!a.members?.some((m) => m.userId === p.id)) await share(r, u, a.id, p.id, p.role);
    return answer(r, u, await nativeJson<PhotoAlbum>(r, u, `/photos/albums/${a.id}`));
  }),
);

/** The person in the path, who must be on the album and not its owner. */
function memberOf(r: ServerRequest, a: PhotoAlbum): string {
  const id = userIdOf(r.params.userId!);
  if (id === a.ownerId) throw new ImmichError(400, "User is owner");
  if (!id || !a.members?.some((m) => m.userId === id)) throw new ImmichError(400, "Album not shared with user");
  return id;
}

on(
  "PUT",
  "/albums/{id}/user/{userId}",
  signedIn(async (r, u) => {
    const a = await openAlbum(r, u, "album.share");
    if (userIdOf(r.params.userId!) !== a.ownerId && a.role !== "owner") throw new ImmichError(400, "Not found or no album.share access");
    await share(r, u, a.id, memberOf(r, a), roleOf((await bodyOf(r.request)).role));
  }),
);

on(
  "DELETE",
  "/albums/{id}/user/{userId}",
  signedIn(async (r, u) => {
    const a = await openAlbum(r, u, "album.read");
    const id = memberOf(r, a);
    if (id !== u.userId && a.role !== "owner") throw new ImmichError(400, "Not found or no album.share access");
    await nativeJson(r, u, `/photos/albums/${a.id}/members/${id}`, { method: "DELETE" });
  }),
);

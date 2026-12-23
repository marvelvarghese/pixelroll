import type { PhotoActivity, PhotoPartners } from "@saas/contracts/photos";
import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { openAlbum } from "./albums.js";
import { userIdOf, type AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, immichJson, ImmichError } from "./http.js";
import { nativeFetch, nativeJson, nativePages, NativeError, sending } from "./native.js";
import { knownPeople, personOf, userWire } from "./people.js";
import { on, type ServerRequest } from "./surface.js";

// Likes and comments on albums, and partners (PXK-5).

const wire = async (r: ServerRequest, a: PhotoActivity) => ({
  id: toImmichId(a.id), createdAt: a.createdAt, type: a.kind, comment: a.text, assetId: a.assetId ? toImmichId(a.assetId) : null, user: userWire(a.userId, (await knownPeople(r)).get(a.userId)),
});

function assetIn(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const id = typeof v === "string" ? fromImmichId(v, "ast") : null;
  if (!id) throw new ImmichError(400, "assetId: an asset id");
  return id;
}

on(
  "GET",
  "/activities",
  signedIn(async (r, u) => {
    const q = r.url.searchParams;
    const [asset, type, level, user] = [assetIn(q.get("assetId")), q.get("type"), q.get("level"), q.get("userId")];
    if ((type !== null && type !== "like" && type !== "comment") || (level !== null && level !== "album" && level !== "asset")) throw new ImmichError(400, "type: like or comment; level: album or asset");
    const a = await openAlbum(r, u, "album.read", "viewer", q.get("albumId"));
    const query = new URLSearchParams({ ...(asset && level !== "album" ? { asset } : {}), ...(type ? { kind: type } : {}) }).toString();
    const all = await nativePages<PhotoActivity>(r, u, `/photos/albums/${a.id}/activities${query ? `?${query}` : ""}`);
    const by = user === null ? null : userIdOf(user);
    return Promise.all(all.filter((x) => (level !== "album" || x.assetId === null) && (user === null || x.userId === by)).map((x) => wire(r, x)));
  }),
);

on(
  "GET",
  "/activities/statistics",
  signedIn(async (r, u) => {
    const q = r.url.searchParams;
    const asset = assetIn(q.get("assetId"));
    const a = await openAlbum(r, u, "album.read", "viewer", q.get("albumId"));
    return nativeJson(r, u, `/photos/albums/${a.id}/activities:count${asset ? `?asset=${asset}` : ""}`);
  }),
);

on(
  "POST",
  "/activities",
  signedIn(async (r, u) => {
    const b = await bodyOf(r.request);
    if (b.type !== "like" && b.type !== "comment") throw new ImmichError(400, "type: like or comment");
    if (b.type === "comment" && !(typeof b.comment === "string" && b.comment.trim())) throw new ImmichError(400, "Comment is required when type is COMMENT");
    if (b.type === "like" && b.comment !== undefined) throw new ImmichError(400, "Comment must not be provided when type is not COMMENT");
    const assetId = assetIn(b.assetId);
    const a = await openAlbum(r, u, "activity.create", "viewer", b.albumId);
    if (!a.activity) throw new ImmichError(400, "Not found or no activity.create access");
    const res = await nativeFetch(r, u, `/photos/albums/${a.id}/activities`, sending("POST", { kind: b.type, ...(assetId ? { assetId } : {}), ...(b.type === "comment" ? { text: b.comment } : {}) }));
    const out = (await res.json().catch(() => null)) as { data?: PhotoActivity; error?: { code?: string; message?: string } } | null;
    if (!res.ok || !out?.data) throw new NativeError(res.status, out?.error?.code ?? "upstream_error", out?.error?.message);
    // Liked already: the like there is, and 200.
    return immichJson(await wire(r, out.data), res.status);
  }),
);

/**
 * Immich names a like or comment without its album; the native API asks for
 * both. The albums a person sees are few, and are looked through for it.
 */
on(
  "DELETE",
  "/activities/{id}",
  signedIn(async (r, u) => {
    const id = fromImmichId(r.params.id!, "act");
    for (const a of id ? await nativeJson<{ id: string }[]>(r, u, "/photos/albums") : []) {
      const res = await nativeFetch(r, u, `/photos/albums/${a.id}/activities/${id}`, { method: "DELETE" });
      if (res.ok) return;
      if (res.status !== 404) break;
    }
    throw new ImmichError(400, "Not found or no activity.delete access");
  }),
);

// ── partners ────────────────────────────────────────────────────────────────

const partners = (r: ServerRequest, u: AppUser) => nativeJson<PhotoPartners>(r, u, "/photos/partners");

on(
  "GET",
  "/partners",
  signedIn(async (r, u) => {
    const direction = r.url.searchParams.get("direction");
    if (direction !== "shared-by" && direction !== "shared-with") throw new ImmichError(400, "direction: shared-by or shared-with");
    const [p, known] = await Promise.all([partners(r, u), knownPeople(r)]);
    // "Shared by" me: those I share with. Whether they show my photos among theirs is theirs to say.
    return direction === "shared-by" ? p.sharedWith.map((x) => ({ ...userWire(x.userId, known.get(x.userId)), inTimeline: false })) : p.sharedBy.map((x) => ({ ...userWire(x.userId, known.get(x.userId)), inTimeline: x.inTimeline }));
  }),
);

on(
  "POST",
  "/partners",
  signedIn(async (r, u) => {
    const id = await personOf(r, (await bodyOf(r.request)).sharedWithId, "Invalid user");
    if ((await partners(r, u)).sharedWith.some((x) => x.userId === id)) throw new ImmichError(400, "Partner already exists");
    await nativeJson(r, u, `/photos/partners/${id}`, { method: "PUT" });
    return { ...userWire(id, (await knownPeople(r)).get(id)), inTimeline: false };
  }),
);

on(
  "PUT",
  "/partners/{id}",
  signedIn(async (r, u) => {
    const { inTimeline } = await bodyOf(r.request);
    if (typeof inTimeline !== "boolean") throw new ImmichError(400, "inTimeline: true or false");
    const id = userIdOf(r.params.id!);
    if (!id || !(await partners(r, u)).sharedBy.some((x) => x.userId === id)) throw new ImmichError(400, "Not found or no partner.update access");
    await nativeJson(r, u, `/photos/partners/${id}`, sending("PATCH", { inTimeline }));
    return { ...userWire(id, (await knownPeople(r)).get(id)), inTimeline };
  }),
);

on(
  "DELETE",
  "/partners/{id}",
  signedIn(async (r, u) => {
    const id = userIdOf(r.params.id!);
    if (!id || !(await partners(r, u)).sharedWith.some((x) => x.userId === id)) throw new ImmichError(400, "Partner not found");
    await nativeJson(r, u, `/photos/partners/${id}`, { method: "DELETE" });
  }),
);

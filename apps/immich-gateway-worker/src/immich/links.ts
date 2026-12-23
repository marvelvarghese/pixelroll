import type { PhotoAlbum, SharedLink } from "@saas/contracts/photos";
import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { controlScope } from "@saas/photos-db";
import { albumWire, openAlbum, visitorAlbum } from "./albums.js";
import { assetIdsOf, assetResponse, viewAssets, visitorAsset, type FeedAsset } from "./assets.js";
import { sha256Hex, userUuid, type AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, ImmichError, immichJson } from "./http.js";
import { nativeJson, NativeError, sending } from "./native.js";
import { passCookie } from "./share-page.js";
import { on, type ServerRequest } from "./surface.js";
import { doorOf, enter, seal, unlock, unseal, visitorAssets, type Visitor } from "./visitor.js";

// Shared links (PXK-5), for the person who makes them. A link is PixelRoll's,
// and is on this server when what it shares is, or when it was made here. The
// key of one made here is kept encrypted, because the app lists links with it;
// one made in the console is listed without, since nobody has it any more.

/** Stands for a password, which nobody can read back. The app sends it again when it was not changed. */
const HIDDEN = "••••••••";
const SLUG_RE = /^[^\s/?#%\\\u0000-\u001f\u007f]{1,100}$/;

interface Kept {
  slug: string | null;
  key: string;
}

/** What is kept of these links here: words for the address, and the key, if it is still the one. */
async function kept(r: ServerRequest, u: AppUser, ids: string[]): Promise<Map<string, Kept>> {
  const c = controlScope(r.env, r.ctx);
  const out = new Map<string, Kept>();
  for (let i = 0; i < ids.length; i += 90) {
    const some = ids.slice(i, i + 90);
    const [rows, links] = await Promise.all([
      c.select<{ link_id: string; sealed_key: string | null; slug: string | null }>("immich_shared_link", { server_id: r.server.id, link_id: { in: some } }),
      c.select<{ id: string; key_hash: string }>("photos_shared_link", { owner_id: u.userId, id: { in: some } }, { columns: ["id", "key_hash"] }),
    ]);
    const hash = new Map(links.map((l) => [l.id, l.key_hash]));
    for (const row of rows) {
      const key = await unseal(r, row.link_id, row.sealed_key);
      out.set(row.link_id, { slug: row.slug, key: key && (await sha256Hex(key)) === hash.get(row.link_id) ? key : "" });
    }
  }
  return out;
}

const wire = (u: { userId: string }, l: SharedLink, k: Kept | undefined, assets: unknown[], album?: unknown) => ({
  id: toImmichId(l.id), description: l.description, password: l.hasPassword ? HIDDEN : null, userId: userUuid(u.userId), key: l.key ?? k?.key ?? "", type: l.kind === "album" ? "ALBUM" : "INDIVIDUAL",
  createdAt: l.createdAt, expiresAt: l.expiresAt, assets, ...(album ? { album } : {}), allowUpload: l.allowUpload, allowDownload: l.allowDownload, showMetadata: l.showMetadata, slug: k?.slug ?? null,
});

/** This person's links that are on this server, as the app wants them. */
async function wires(r: ServerRequest, u: AppUser, links: SharedLink[]) {
  const [albums, photos, here] = await Promise.all([
    links.some((l) => l.albumId) ? nativeJson<PhotoAlbum[]>(r, u, "/photos/albums").then((all) => new Map(all.map((a) => [a.id, a]))) : new Map<string, PhotoAlbum>(),
    viewAssets(r, u, [...new Set(links.flatMap((l) => l.assetIds ?? []))]),
    kept(r, u, links.map((l) => l.id)),
  ]);
  const shared = new Set(links.flatMap((l) => l.albumId ?? []));
  const out = [];
  for (const l of links) {
    const album = l.albumId ? albums.get(l.albumId) : undefined;
    const assets = (l.assetIds ?? []).flatMap((id): FeedAsset[] => (photos.has(id) ? [photos.get(id)!] : []));
    if (l.albumId ? !album : assets.length === 0 && !here.has(l.id)) continue;
    out.push(wire(u, l, here.get(l.id), assets.map(assetResponse), album && (await albumWire(r, u, album, shared))));
  }
  return out;
}

const mine = (r: ServerRequest, u: AppUser, album?: string) => nativeJson<SharedLink[]>(r, u, `/photos/shared-links?assets=true${album ? `&album=${album}` : ""}`);

/** The link in the path, if it is this person's and on this server. */
async function linkIn(r: ServerRequest, u: AppUser) {
  const id = fromImmichId(r.params.id!, "shl");
  const native = id && (await mine(r, u)).find((l) => l.id === id);
  const [out] = native ? await wires(r, u, [native]) : [];
  if (!native || !out) throw new ImmichError(400, "Shared link not found");
  return { native, wire: out };
}

on(
  "GET",
  "/shared-links",
  signedIn(async (r, u) => {
    const [id, albumId] = [r.url.searchParams.get("id"), r.url.searchParams.get("albumId")];
    const album = albumId === null ? undefined : fromImmichId(albumId, "alb");
    if (album === null) return [];
    const links = await mine(r, u, album);
    return wires(r, u, id === null ? links : links.filter((l) => toImmichId(l.id) === id));
  }),
);

async function visited(r: ServerRequest, v: Visitor) {
  const { link, view } = v;
  const assets = link.kind === "individual" ? (await visitorAssets(r, v)).map((a) => visitorAsset(v, a)) : [];
  const l: SharedLink = { ...link, ...view, id: link.id, kind: link.kind, albumId: link.albumId, assetCount: null, hasPassword: v.pass !== null, uploads: 0, expired: false, createdAt: link.createdAt, key: v.key };
  return wire(v, l, { key: v.key, slug: link.slug }, assets, visitorAlbum(v));
}

on("GET", "/shared-links/me", signedIn(() => {
  throw new ImmichError(403, "Forbidden");
}, visited));

on("POST", "/shared-links/login", async (r) => {
  const door = await doorOf(r);
  if (!door) throw new ImmichError(401, "Authentication required");
  const { password } = await bodyOf(r.request);
  if (typeof password !== "string" || !password) throw new ImmichError(400, "password is required");
  const { pass, cookie } = await unlock(r, door, password).catch((err) => {
    throw err instanceof NativeError && err.code === "validation_failed" ? new ImmichError(400, "Shared link is not password protected") : err;
  });
  const res = immichJson(await visited(r, await enter(r, { ...door, pass })), r.op.status);
  res.headers.append("set-cookie", passCookie(cookie, r.url.pathname.slice(0, r.url.pathname.indexOf("/api/"))));
  return res;
});

on("GET", "/shared-links/{id}", signedIn(async (r, u) => (await linkIn(r, u)).wire));

// ── making and changing them ────────────────────────────────────────────────

/** Immich's choices as the native API's; what is not given is left out. */
function choices(b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of ["description", "expiresAt", "allowUpload", "allowDownload", "showMetadata"]) if (b[f] !== undefined) out[f] = b[f];
  // An original says all that `showMetadata` leaves out; the native API refuses to be asked for both.
  if (b.showMetadata === false) out.allowDownload = false;
  if (b.password !== undefined && b.password !== HIDDEN) out.password = b.password || null;
  return out;
}

function slugOf(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  const slug = typeof v === "string" ? v.trim() : v;
  if (slug === null || slug === "") return null;
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) throw new ImmichError(400, "slug: up to 100 characters, without spaces, slashes, or any of ? # %");
  return slug;
}

/** Is a link's address free on this server? One of a link that is gone, is. */
async function freeSlug(r: ServerRequest, slug: string, linkId?: string): Promise<void> {
  const c = controlScope(r.env, r.ctx);
  const row = await c.first<{ link_id: string }>("immich_shared_link", { server_id: r.server.id, slug });
  if (!row || row.link_id === linkId) return;
  if (await c.first("photos_shared_link", { id: row.link_id }, { columns: ["id"] })) throw new ImmichError(400, "Failed to save shared link");
  await c.delete("immich_shared_link", { link_id: row.link_id });
}

const taken = (err: unknown): never => {
  throw /UNIQUE/i.test(String(err)) ? new ImmichError(400, "Failed to save shared link") : err;
};

on(
  "POST",
  "/shared-links",
  signedIn(async (r, u) => {
    const b = await bodyOf(r.request);
    const slug = slugOf(b.slug) ?? null;
    let what: Record<string, unknown>;
    if (b.type === "ALBUM") {
      if (!b.albumId) throw new ImmichError(400, "albumId is required for type ALBUM");
      if (Array.isArray(b.assetIds) && b.assetIds.length) throw new ImmichError(400, "assetIds can only be used with type INDIVIDUAL");
      what = { albumId: (await openAlbum(r, u, "album.share", "owner", b.albumId)).id };
    } else if (b.type === "INDIVIDUAL") {
      if (b.albumId) throw new ImmichError(400, "albumId can only be used with type ALBUM");
      const ids = assetIdsOf(b.assetIds ?? [], "assetIds");
      if (ids.length === 0) throw new ImmichError(400, "assetIds are required for type INDIVIDUAL");
      what = { assetIds: ids };
    } else throw new ImmichError(400, "type: ALBUM or INDIVIDUAL");
    // Here it can only be a copy of another link, whose password nobody has: never a new link without one.
    if (b.password === HIDDEN) throw new ImmichError(400, "password: choose one for this link");
    if (slug && !r.env.IMMICH_LINKS_KEY) throw new ImmichError(400, "This server cannot give links an address of their own");
    if (slug) await freeSlug(r, slug);
    const chosen = { allowDownload: true, showMetadata: true, ...choices(b) };
    const made = await nativeJson<SharedLink>(r, u, "/photos/shared-links", sending("POST", { ...chosen, ...what })).catch((err) => {
      throw err instanceof NativeError && err.code === "asset_not_found" ? new ImmichError(400, "Not found or no asset.share access") : err;
    });
    try {
      await controlScope(r.env, r.ctx).insert("immich_shared_link", { link_id: made.id, server_id: r.server.id, sealed_key: await seal(r, made.id, made.key!), slug, created_at: Date.now() });
    } catch (err) {
      await nativeJson(r, u, `/photos/shared-links/${made.id}`, { method: "DELETE" });
      taken(err);
    }
    const [out] = await wires(r, u, [{ ...made, ...(what.assetIds ? { assetIds: what.assetIds as string[] } : {}) }]);
    return out;
  }),
);

on(
  "PATCH",
  "/shared-links/{id}",
  signedIn(async (r, u) => {
    const { native } = await linkIn(r, u);
    const b = await bodyOf(r.request);
    const slug = slugOf(b.slug);
    const c = controlScope(r.env, r.ctx);
    if (slug) {
      await freeSlug(r, slug, native.id);
      if (!(await kept(r, u, [native.id])).get(native.id)?.key) throw new ImmichError(400, "Only a link made in this app can have an address of its own");
    }
    const patch = choices(b);
    const now = Object.keys(patch).length ? await nativeJson<SharedLink>(r, u, `/photos/shared-links/${native.id}`, sending("PATCH", patch)) : native;
    if (slug !== undefined) await c.update("immich_shared_link", { link_id: native.id, server_id: r.server.id }, { slug }).catch(taken);
    const [out] = await wires(r, u, [{ ...now, ...(native.assetIds ? { assetIds: native.assetIds } : {}) }]);
    return out;
  }),
);

on(
  "DELETE",
  "/shared-links/{id}",
  signedIn(async (r, u) => {
    const { native } = await linkIn(r, u);
    await nativeJson(r, u, `/photos/shared-links/${native.id}`, { method: "DELETE" });
    await controlScope(r.env, r.ctx).delete("immich_shared_link", { link_id: native.id });
  }),
);

/** Photos into a link, or out of it; answers for each in the order given. */
async function photos(r: ServerRequest, u: AppUser, remove: boolean) {
  const { native } = await linkIn(r, u);
  if (native.kind !== "individual") throw new ImmichError(400, "Invalid shared link type");
  const ids = assetIdsOf((await bodyOf(r.request)).assetIds, "assetIds");
  const all = [...new Set(ids)];
  const [done, refused] = [new Set<string>(), new Set<string>()];
  for (let i = 0; i < all.length; i += 500) {
    const n = await nativeJson<{ added?: string[]; refused?: string[]; removed?: string[] }>(r, u, `/photos/shared-links/${native.id}/assets${remove ? ":remove" : ""}`, sending("POST", { assetIds: all.slice(i, i + 500) }));
    (n.added ?? n.removed ?? []).forEach((x) => done.add(x));
    n.refused?.forEach((x) => refused.add(x));
  }
  return ids.map((id) => (done.has(id) ? { assetId: toImmichId(id), success: true } : { assetId: toImmichId(id), success: false, error: remove ? "not_found" : refused.has(id) ? "no_permission" : "duplicate" }));
}
on("PUT", "/shared-links/{id}/assets", signedIn((r, u) => photos(r, u, false)));
on("DELETE", "/shared-links/{id}/assets", signedIn((r, u) => photos(r, u, true)));

import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { assetResponse, base64ToHex, viewAssets, visitorAsset, type FeedAsset } from "./assets.js";
import type { AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, flag, ImmichError } from "./http.js";
import { nativeFetch, nativeJson, NativeError, sending } from "./native.js";
import { on, type ServerRequest } from "./surface.js";
import { visitorAssets } from "./visitor.js";

// Search, statistics and the map (PXK-7), on the native search. Immich has two
// ways to ask: flat fields, which its apps send, and since 3.2 a `filter` of
// comparisons. The second is read as the first where that can say the same.
// Search by meaning is off: no model is connected to it (PXI).

type Body = Record<string, unknown>;
const NAMES = ["city", "state", "country", "make", "model", "lensModel"] as const;
const CURSOR_RE = /^o(\d{1,7})$/;
const VISIBILITY = ["timeline", "archive", "hidden", "locked"];

export const locked = () => new ImmichError(403, "The locked folder is only in PixelRoll's web app");

const ids = (v: unknown, prefix: "alb" | "tag" | "per", field: string): string[] => {
  if (!Array.isArray(v)) throw new ImmichError(400, `${field}: a list of ids`);
  return v.map((x) => {
    const id = typeof x === "string" ? fromImmichId(x, prefix) : null;
    if (!id) throw new ImmichError(400, `${field}: ids`);
    return id;
  });
};

/** What Immich asks for as the native filter; null where nothing here can match. */
export function nativeFilter(b: Body): Body | null {
  const out: Body = {};
  if (b.visibility !== undefined && !VISIBILITY.includes(b.visibility as string)) throw new ImmichError(400, `visibility: ${VISIBILITY.join(", ")}`);
  if (b.visibility === "locked") throw locked();
  out.visibility = b.visibility ?? "unlocked";
  if (b.isOffline === true || b.libraryId) return null;
  if (Array.isArray(b.personIds) && b.personIds.length) out.personIds = ids(b.personIds, "per", "personIds");
  if (typeof b.ocr === "string" && b.ocr.trim()) out.textInPhoto = b.ocr.trim();
  if (b.type !== undefined) {
    if (b.type !== "IMAGE" && b.type !== "VIDEO") return null;
    out.kinds = b.type === "VIDEO" ? ["video"] : ["image", "raw", "live"];
  }
  if (b.isMotion === true) out.kinds = ["live"];
  if (b.isFavorite !== undefined) out.favourite = b.isFavorite;
  if (b.isNotInAlbum === true) out.notInAlbum = true;
  for (const [from, to] of [["takenBefore", "takenBefore"], ["takenAfter", "takenAfter"], ["createdBefore", "addedBefore"], ["createdAfter", "addedAfter"], ["updatedBefore", "updatedBefore"], ["updatedAfter", "updatedAfter"], ["trashedBefore", "trashedBefore"], ["trashedAfter", "trashedAfter"]] as const) if (b[from] !== undefined) out[to] = b[from];
  if (b.withDeleted === true && out.trashedBefore === undefined && out.trashedAfter === undefined) out.trashed = "any";
  const without = NAMES.filter((k) => b[k] === null) as string[];
  for (const k of NAMES) if (typeof b[k] === "string" && b[k]) out[k] = b[k];
  if (b.rating === null) without.push("rating");
  else if (b.rating !== undefined) {
    if (b.rating === -1) return null; // "rejected": there is no such thing here
    out.ratingIs = b.rating;
  }
  if (without.length) out.without = without;
  if (b.checksum) {
    const hex = typeof b.checksum === "string" ? base64ToHex(b.checksum) : null;
    if (!hex) throw new ImmichError(400, "checksum: a SHA-1, in base64 or hex");
    out.checksumSha1 = hex;
  }
  if (b.id) {
    const id = fromImmichId(String(b.id), "ast");
    if (!id) return null;
    out.assetIds = [id];
  }
  if (typeof b.originalFileName === "string" && b.originalFileName) out.filename = b.originalFileName;
  if (typeof b.description === "string" && b.description) out.description = b.description;
  if (Array.isArray(b.albumIds) && b.albumIds.length) out.albumIds = ids(b.albumIds, "alb", "albumIds");
  if (Array.isArray(b.tagIds) && b.tagIds.length) out.tagIds = ids(b.tagIds, "tag", "tagIds");
  if (b.minFileSize !== undefined) out.minBytes = Number(b.minFileSize);
  return out;
}

/** The newer `filter` as flat fields, or 400 for what they cannot say. */
export function flat(b: Body): Body {
  if (b.filter === undefined) return b;
  const f = (b.filter ?? {}) as Record<string, Record<string, unknown>>;
  const out: Body = {};
  const no = (k: string) => new ImmichError(400, `filter.${k}: PixelRoll cannot search by this yet`);
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined) continue;
    const ops = v && typeof v === "object" ? Object.keys(v) : [];
    const only = (op: string) => {
      if (ops.length !== 1 || ops[0] !== op) throw no(k);
      return v[op];
    };
    if (["id", "libraryId", "type", "visibility", "isFavorite", "isMotion", "isOffline", "isEncoded", "checksum", "rating", ...NAMES].includes(k)) out[k] = only("eq");
    else if (k === "description" || k === "originalFileName") out[k] = String(only("like")).replace(/^%|%$/g, "");
    else if (k === "albumIds") out[k] = only("any");
    else if (k === "tagIds" || k === "personIds") out[k] = (v.any as unknown[] | undefined)?.length === 1 ? v.any : only("all");
    else if (k === "hasAlbums" && only("eq") === false) out.isNotInAlbum = true;
    else if (["takenAt", "createdAt", "updatedAt", "trashedAt"].includes(k)) {
      const name = k.slice(0, -2);
      for (const op of ops) {
        // The native range takes its start and leaves its end out.
        const t = Date.parse(String(v[op]));
        if (!Number.isFinite(t) || !["gt", "gte", "lt", "lte"].includes(op)) throw no(k);
        out[`${name}${op.startsWith("g") ? "After" : "Before"}`] = new Date(t + (op === "gt" || op === "lte" ? 1 : 0)).toISOString();
      }
    } else if (k === "fileSizeInBytes") out.minFileSize = only("gte");
    else throw no(k);
  }
  return { ...b, ...out };
}

const count = (v: unknown, otherwise: number, most: number, field: string): number => {
  const n = v === undefined ? otherwise : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > most) throw new ImmichError(400, `${field}: 1 to ${most}`);
  return n;
};

/** Photos the native search finds, `most` from the `offset`th, in its order. */
export async function find(r: ServerRequest, u: AppUser, body: Body, most: number, offset = 0): Promise<FeedAsset[]> {
  const out: string[] = [];
  while (out.length < most) {
    const limit = Math.min(500, most - out.length);
    const page = await nativeJson<{ id: string }[]>(r, u, "/photos/search", sending("POST", { ...body, limit, offset: offset + out.length })).catch((err) => {
      // An album that is not theirs, or not on this server.
      throw err instanceof NativeError && err.code === "not_found" ? new ImmichError(400, "Not found or no album.read access") : err;
    });
    out.push(...page.map((a) => a.id));
    if (page.length < limit || body.shuffled) break;
  }
  const seen = await viewAssets(r, u, out);
  return out.flatMap((id) => (seen.has(id) ? [seen.get(id)!] : []));
}

const answer = (items: unknown[], next: { page?: number; cursor?: string } = {}) => ({ assets: { count: items.length, items, nextPage: next.page ? String(next.page) : null, nextCursor: next.cursor ?? null } });

on(
  "POST",
  "/search/metadata",
  signedIn(
    async (r, u) => {
      const given = await bodyOf(r.request);
      const b = flat(given);
      const size = count(b.size, 250, 1000, "size");
      const order = (b.orderBy ?? {}) as { field?: string; direction?: string };
      const [dir, by] = [order.direction ?? b.order ?? "desc", order.field === "createdAt" ? "addedAt" : order.field === "fileSizeInBytes" ? "size" : "takenAt"];
      if (dir !== "asc" && dir !== "desc") throw new ImmichError(400, "order: asc or desc");
      const cursor = typeof b.cursor === "string" ? CURSOR_RE.exec(b.cursor) : null;
      if (b.cursor && !cursor) throw new ImmichError(400, "Invalid cursor");
      const offset = cursor ? Number(cursor[1]) : (count(b.page, 1, 100_000, "page") - 1) * size;
      const f = nativeFilter(b);
      if (!f) return answer([]);
      const found = await find(r, u, { ...f, order: dir, by }, size + 1, offset);
      const more = found.length > size;
      return answer(found.slice(0, size).map(assetResponse), more ? (given.filter === undefined ? { page: offset / size + 2 } : { cursor: `o${offset + size}` }) : {});
    },
    async (r, v) => {
      const b = flat(await bodyOf(r.request));
      if (!Array.isArray(b.albumIds) || !b.albumIds.length) throw new ImmichError(400, "Shared link access is only allowed in combination with an albumIds filter");
      if (!v.link.albumId || b.albumIds.some((x) => x !== toImmichId(v.link.albumId!))) throw new ImmichError(400, "Not found or no album.read access");
      const [size, page] = [count(b.size, 250, 1000, "size"), count(b.page, 1, 100_000, "page")];
      const all = await visitorAssets(r, v);
      if (b.order === "asc") all.reverse();
      return answer(all.slice((page - 1) * size, page * size).map((a) => visitorAsset(v, a)), page * size < all.length ? { page: page + 1 } : {});
    },
  ),
);

on("POST", "/search/random", signedIn(async (r, u) => {
  const b = flat(await bodyOf(r.request));
  const f = nativeFilter(b);
  return f ? (await find(r, u, { ...f, shuffled: true }, Math.min(500, count(b.size, 250, 1000, "size")))).map(assetResponse) : [];
}));

on("POST", "/search/large-assets", signedIn(async (r, u) => {
  const b: Body = {};
  r.url.searchParams.forEach((v, k) => (b[k] = v));
  Object.assign(b, await bodyOf(r.request));
  const f = nativeFilter({ ...b, ...(typeof b.isFavorite === "string" ? { isFavorite: b.isFavorite === "true" } : {}) });
  return f ? (await find(r, u, { ...f, by: "size", order: "desc" }, count(b.size, 250, 1000, "size"))).map(assetResponse) : [];
}));

type Stats = { total: number; images: number; videos: number; bytes: number };
const stats = (r: ServerRequest, u: AppUser, f: Body) => nativeJson<Stats>(r, u, "/photos/search:count", sending("POST", f));

on("POST", "/search/statistics", signedIn(async (r, u) => {
  const f = nativeFilter(flat(await bodyOf(r.request)));
  return { total: f ? (await stats(r, u, f)).total : 0 };
}));

on("GET", "/assets/statistics", signedIn(async (r, u) => {
  const q = r.url.searchParams;
  const [favourite, trashed, visibility] = [flag(q, "isFavorite"), flag(q, "isTrashed"), q.get("visibility")];
  if (visibility === "locked") throw locked();
  // Not said: what is in the timeline and the archive, as Immich counts.
  const all = await Promise.all((visibility ? [visibility] : ["timeline", "archive"]).map((v) => stats(r, u, { visibility: v, ...(favourite === undefined ? {} : { favourite }), ...(trashed ? { trashed } : {}) })));
  const sum = (k: "images" | "videos" | "total") => all.reduce((n, s) => n + s[k], 0);
  return { images: sum("images"), videos: sum("videos"), total: sum("total") };
}));

on("POST", "/search/smart", signedIn(() => {
  throw new ImmichError(400, "Smart search is not enabled");
}));

// ── what there is to search for ─────────────────────────────────────────────

type Value = { value: string; count: number; coverAssetId: string; label?: string };
const values = (r: ServerRequest, u: AppUser, field: string, f: Body = {}) => nativeJson<Value[]>(r, u, "/photos/search:values", sending("POST", { visibility: "unlocked", ...f, field }));

const SUGGESTIONS: Record<string, string> = { country: "country", state: "state", city: "city", "camera-make": "make", "camera-model": "model", "camera-lens-model": "lensModel" };
on("GET", "/search/suggestions", signedIn(async (r, u) => {
  const q = r.url.searchParams;
  const field = SUGGESTIONS[q.get("type") ?? ""];
  if (!field) throw new ImmichError(400, `type: ${Object.keys(SUGGESTIONS).join(", ")}`);
  const f: Body = {};
  for (const k of ["country", "state", "make", "model", "lensModel"]) if (q.get(k) && k !== field) f[k] = q.get(k);
  const found = (await values(r, u, field, f)).map((v) => v.label ?? v.value).sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  return flag(q, "includeNull") ? [...found, null] : found;
}));

/** The newest photo of each place that has at least `least`. */
async function cities(r: ServerRequest, u: AppUser, most: number, least = 1) {
  const all = (await values(r, u, "city", { visibility: "timeline" })).filter((c) => c.count >= least).slice(0, most);
  const seen = await viewAssets(r, u, all.map((c) => c.coverAssetId));
  return all.flatMap((c) => (seen.has(c.coverAssetId) ? [{ value: c.value, data: assetResponse(seen.get(c.coverAssetId)!) }] : []));
}
on("GET", "/search/cities", signedIn(async (r, u) => (await cities(r, u, 1000)).map((c) => c.data)));

on("GET", "/search/explore", signedIn(async (r, u) => {
  const [towns, recent] = await Promise.all([cities(r, u, 12, 5), find(r, u, { visibility: "timeline", by: "addedAt" }, 12)]);
  return [
    { fieldName: "exifInfo.city", items: towns },
    { fieldName: "createdAt", items: recent.map((a) => ({ value: new Date(a.createdAt).toISOString(), data: assetResponse(a) })) },
  ];
}));

/** Places by name: of those this person has photos in. PixelRoll asks no one else where a name is. */
on("GET", "/search/places", signedIn(async (r, u) => {
  const name = r.url.searchParams.get("name")?.trim().toLowerCase();
  if (!name) throw new ImmichError(400, "name is required");
  const found = (await values(r, u, "city", { visibility: "timeline" })).filter((c) => c.value.toLowerCase().includes(name)).slice(0, 20);
  const seen = await viewAssets(r, u, found.map((c) => c.coverAssetId));
  return found.flatMap((c) => {
    const a = seen.get(c.coverAssetId);
    return a?.geo ? [{ name: c.value, latitude: a.geo.lat, longitude: a.geo.lon, ...(a.place?.state ? { admin1name: a.place.state } : {}) }] : [];
  });
}));

// ── the map ─────────────────────────────────────────────────────────────────

type Marker = { assetId: string; lat: number; lon: number; city: string | null; state: string | null; countryName: string | null };

on("GET", "/map/markers", signedIn(async (r, u) => {
  const q = r.url.searchParams;
  const [archived, favourite, partners, albums, visibility] = [flag(q, "isArchived"), flag(q, "isFavorite"), flag(q, "withPartners"), flag(q, "withSharedAlbums"), q.get("visibility")];
  if (visibility === "locked") throw locked();
  const [after, before] = [q.get("fileCreatedAfter"), q.get("fileCreatedBefore")];
  const base = { ...(favourite === undefined ? {} : { favourite }), ...(after ? { takenAfter: after } : {}), ...(before ? { takenBefore: before } : {}) };
  const ask = (f: Body) => nativeJson<Marker[]>(r, u, "/photos/search:markers", sending("POST", { ...base, ...f }));
  const asked = visibility ? [visibility] : archived ? ["timeline", "archive"] : ["timeline"];
  const shared = albums ? (await nativeJson<{ id: string }[]>(r, u, "/photos/albums")).map((a) => a.id).slice(0, 50) : [];
  const all = await Promise.all([...asked.map((v) => ask({ visibility: v, ...(partners && v === "timeline" ? { partners: true } : {}) })), ...(shared.length ? [ask({ albumIds: shared, visibility: "timeline" })] : [])]);
  const seen = new Set<string>();
  return all.flat().filter((m) => !seen.has(m.assetId) && seen.add(m.assetId)).map((m) => ({ id: toImmichId(m.assetId), lat: m.lat, lon: m.lon, city: m.city, state: m.state, country: m.countryName }));
}));

on("GET", "/map/reverse-geocode", signedIn(async (r, u) => {
  const q = new URLSearchParams({ lat: r.url.searchParams.get("lat") ?? "", lon: r.url.searchParams.get("lon") ?? "" });
  const res = await nativeFetch(r, u, `/photos/map/place?${q}`);
  if (!res.ok) throw new ImmichError(400, "lat, lon: degrees");
  const { data } = (await res.json()) as { data: { city: string; state: string | null; countryName: string } | null };
  return data ? [{ city: data.city, state: data.state, country: data.countryName }] : [];
}));

on("GET", "/albums/{id}/map-markers", signedIn(async (r, u) => {
  const id = fromImmichId(r.params.id!, "alb");
  if (!id) throw new ImmichError(400, "Not found or no album.read access");
  const found = await nativeJson<Marker[]>(r, u, "/photos/search:markers", sending("POST", { albumIds: [id] })).catch((err) => {
    throw err instanceof NativeError && err.status === 404 ? new ImmichError(400, "Not found or no album.read access") : err;
  });
  return found.map((m) => ({ id: toImmichId(m.assetId), lat: m.lat, lon: m.lon, city: m.city, state: m.state, country: m.countryName }));
}, () => [])); // a shared link does not say where photos were taken

// ── the timeline ────────────────────────────────────────────────────────────

/** What a timeline's query asks for, as a native filter. */
export function timelineFilter(q: URLSearchParams, users: { me: string; of: (uuid: string) => string | null }): Body | null {
  const [favourite, trashed, stacked, partners, coordinates, visibility] = [flag(q, "isFavorite"), flag(q, "isTrashed"), flag(q, "withStacked"), flag(q, "withPartners"), flag(q, "hasCoordinates"), q.get("visibility")];
  const f = nativeFilter({ visibility: visibility ?? (q.get("albumId") || trashed ? undefined : "timeline"), ...(q.get("albumId") ? { albumIds: [q.get("albumId")] } : {}), ...(q.get("tagId") ? { tagIds: [q.get("tagId")] } : {}), ...(q.get("personId") ? { personIds: [q.get("personId")] } : {}), ...(favourite === undefined ? {} : { isFavorite: favourite }) });
  if (!f) return null;
  const user = q.get("userId");
  if (user !== null) {
    const id = users.of(user);
    if (!id) throw new ImmichError(400, "Not found or no timeline.read access");
    if (id !== users.me) f.ownerId = id;
  }
  return { ...f, ...(trashed ? { trashed } : {}), ...(stacked ? { collapseStacks: true } : {}), ...(partners ? { partners } : {}), ...(coordinates === undefined ? {} : { hasPlace: coordinates }), ...(q.get("bbox") ? { box: q.get("bbox") } : {}) };
}

export const months = (r: ServerRequest, u: AppUser, f: Body) => nativeJson<{ bucket: string; count: number }[]>(r, u, "/photos/search:months", sending("POST", f));


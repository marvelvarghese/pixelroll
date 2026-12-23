import type { PhotoTag, SharedAsset } from "@saas/contracts/photos";
import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import type { AppUser } from "./auth.js";
import { userUuid } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, ImmichError, immichError, immichJson } from "./http.js";
import { NativeError, nativeFetch, nativeJson, rolesOn, sending, serverLibraries, uploadLibrary } from "./native.js";
import { peopleIn } from "./people.js";
import { on, type ServerRequest } from "./surface.js";
import { visitFailure, visitFetch, visitorAssets, type Visitor } from "./visitor.js";

const OFFSET_RE = /^(?:UTC|GMT)?([+-])(\d{1,2})(?::?(\d{2}))?$/i;
const ZONE_RE = /(Z|[+-]\d{2}:\d{2})$/;

// PX-20: assets: upload, read, thumbnails and originals, bulk-upload-check,
// and the timeline. Native ids (`ast_<ULID>`) go on the wire as UUIDs.

export interface FeedAsset {
  id: string; ownerId: string; libraryId: string; checksumSha1: string; kind: string; mime: string; sizeBytes: number; originalName: string | null;
  takenAt: number; tz: string | null; width: number | null; height: number | null; durationMs: number | null; exif: Record<string, unknown> | null;
  geo: { lat: number; lon: number } | null; favourite: boolean; visibility: string; trashedAt: number | null; createdAt: number; updatedAt: number;
  /** The video of a live photo, where it is a file of its own. */
  motionAssetId?: string | null;
  /** A motion photo in one file: the app asks for its video as if it were a photo of its own (`insideOf`). */
  motionInside?: boolean;
  /** With one photo or some, not in the feed. */
  tags?: PhotoTag[];
  stack?: { id: string; primaryAssetId: string; count: number } | null;
  place?: { city: string; state: string | null; country: string; countryName: string } | null;
}

/** A tag as the app knows it: under another, if that is a tag too. */
export function tagWire(t: PhotoTag, all: PhotoTag[]) {
  const parts = t.name.split("/");
  const parent = parts.length > 1 ? all.find((x) => x.name.toLowerCase() === parts.slice(0, -1).join("/").toLowerCase()) : undefined;
  return { id: toImmichId(t.id), ...(parent ? { parentId: toImmichId(parent.id) } : {}), name: parts.at(-1)!, value: t.name, createdAt: t.createdAt, updatedAt: t.createdAt, ...(t.color ? { color: t.color } : {}) };
}

export const iso = (ms: number) => new Date(ms).toISOString();
export const hexToBase64 = (h: string) => btoa(String.fromCharCode(...(h.match(/../g) ?? []).map((x) => parseInt(x, 16))));
export function base64ToHex(b: string): string | null {
  if (/^[0-9a-f]{40}$/.test(b)) return b;
  try {
    const raw = atob(b);
    return raw.length === 20 ? [...raw].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("") : null;
  } catch {
    return null;
  }
}

/** The camera's local time, as Immich's `localDateTime` (UTC-shaped, local wall clock). */
export const TZ_RE = /^([+-])(\d{2}):(\d{2})$/;

export function localDateTime(takenAt: number, tz: string | null): string {
  const m = tz ? TZ_RE.exec(tz) : null;
  const offset = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60_000 : 0;
  return iso(takenAt + offset);
}

/**
 * The video inside a motion photo, named as an asset: the photo's own id with
 * its first bit set, which no id of ours has before the year 6429. Only its
 * playback can be asked for.
 */
export const insideOf = (uuid: string) => `${(parseInt(uuid[0]!, 16) | 8).toString(16)}${uuid.slice(1)}`;
const holderOf = (uuid: string) => (/^[89a-f]/i.test(uuid) ? `${(parseInt(uuid[0]!, 16) & 7).toString(16)}${uuid.slice(1)}` : null);

export function syncAsset(a: FeedAsset) {
  return {
    id: toImmichId(a.id), ownerId: userUuid(a.ownerId), originalFileName: a.originalName ?? `${a.id}`, thumbhash: null,
    checksum: hexToBase64(a.checksumSha1), fileCreatedAt: iso(a.takenAt), fileModifiedAt: iso(a.takenAt), localDateTime: localDateTime(a.takenAt, a.tz),
    createdAt: iso(a.createdAt), type: a.kind === "video" ? "VIDEO" : "IMAGE", deletedAt: a.trashedAt ? iso(a.trashedAt) : null, isFavorite: a.favourite,
    visibility: a.visibility, duration: a.durationMs, livePhotoVideoId: a.motionAssetId ? toImmichId(a.motionAssetId) : a.motionInside ? insideOf(toImmichId(a.id)) : null, stackId: a.stack ? toImmichId(a.stack.id) : null, libraryId: null, width: a.width, height: a.height, isEdited: false,
  };
}

export function syncExif(a: FeedAsset) {
  const x = (a.exif ?? {}) as Record<string, unknown>;
  const n = (k: string) => (typeof x[k] === "number" ? (x[k] as number) : null);
  const str = (k: string) => (typeof x[k] === "string" ? (x[k] as string) : null);
  return {
    assetId: toImmichId(a.id), make: str("make"), model: str("model"), lensModel: str("lensModel"), exifImageWidth: a.width, exifImageHeight: a.height,
    fileSizeInByte: a.sizeBytes, orientation: x.orientation !== undefined ? String(x.orientation) : null, dateTimeOriginal: iso(a.takenAt), modifyDate: iso(a.takenAt),
    timeZone: a.tz, latitude: a.geo?.lat ?? null, longitude: a.geo?.lon ?? null, fNumber: n("fNumber"), exposureTime: str("exposureTime"), iso: n("iso"),
    focalLength: n("focalLength"), city: a.place?.city ?? null, state: a.place?.state ?? null, country: a.place?.countryName ?? null, description: str("description") ?? "", projectionType: null, rating: n("rating"), profileDescription: null, fps: null,
  };
}

/** "2023-11-20T01:11:00.5+00:00", as Immich answers a photo's own times. */
const pgTime = (ms: number) => `${iso(ms).replace(/\.?0*Z$/, "")}+00:00`;
/** "-07:00" → "UTC-7" */
function zoneName(tz: string | null): string | null {
  const m = tz ? TZ_RE.exec(tz) : null;
  if (!m) return tz;
  const [h, min] = [Number(m[2]), Number(m[3])];
  return h || min ? `UTC${m[1]}${h}${min ? `:${m[3]}` : ""}` : "UTC";
}

export function assetResponse(a: FeedAsset) {
  const s = syncAsset(a);
  return {
    ...s, updatedAt: iso(a.updatedAt), originalPath: `/library/${s.id}`, originalMimeType: a.mime, isArchived: a.visibility === "archive", isTrashed: a.trashedAt !== null,
    isOffline: false, hasMetadata: true,
    exifInfo: { ...syncExif(a), dateTimeOriginal: pgTime(a.takenAt), modifyDate: pgTime(a.takenAt), timeZone: zoneName(a.tz) }, tags: (a.tags ?? []).map((t) => tagWire(t, a.tags!)), stack: a.stack ? { id: toImmichId(a.stack.id), primaryAssetId: toImmichId(a.stack.primaryAssetId), assetCount: a.stack.count } : null, people: [], duplicateId: null, owner: undefined,
  };
}

/** A photo as a visitor may see it, in the native feed's terms: what is not shown is left empty. */
export function asFeed(v: Visitor, a: SharedAsset): FeedAsset {
  const at = Date.parse(a.takenAt ?? v.link.createdAt);
  return {
    id: a.id, ownerId: v.userId, libraryId: "", checksumSha1: "", kind: a.kind, mime: a.mime ?? "", sizeBytes: a.sizeBytes ?? 0, originalName: a.name ?? null, takenAt: at, tz: null, width: a.width, height: a.height,
    durationMs: a.durationMs, exif: null, geo: null, favourite: false, visibility: "timeline", trashedAt: null, createdAt: at, updatedAt: at,
  };
}

/** The same as an asset of the app's: only what it is made of, unless the link shows more. */
export function visitorAsset(v: Visitor, a: SharedAsset) {
  const w = assetResponse(asFeed(v, a));
  if (v.link.showMetadata) return w;
  return { id: w.id, type: w.type, thumbhash: null, ...(a.mime ? { originalMimeType: a.mime } : {}), localDateTime: w.localDateTime, duration: w.duration, livePhotoVideoId: null, hasMetadata: false, width: w.width, height: w.height };
}

/** Photos this person may see on this server, by native id: their own, and those shared with them. */
export async function viewAssets(r: ServerRequest, u: AppUser, ids: string[]): Promise<Map<string, FeedAsset>> {
  const out = new Map<string, FeedAsset>();
  for (let i = 0; i < ids.length; i += 500) {
    const { assets } = await nativeJson<{ assets: Record<string, FeedAsset> }>(r, u, "/photos/assets:view", sending("POST", { assetIds: ids.slice(i, i + 500) }));
    // The locked folder asks for a PIN, which this gateway has none of yet.
    for (const [id, a] of Object.entries(assets)) if (a.visibility !== "locked") out.set(id, a);
  }
  return out;
}

async function getAsset(r: ServerRequest, u: AppUser, immichId: string): Promise<FeedAsset | null> {
  const id = fromImmichId(immichId, "ast");
  return id ? ((await viewAssets(r, u, [id])).get(id) ?? null) : null;
}

/** Native ids for the app's, or 400 for something that is no id. */
export function assetIdsOf(v: unknown, field = "ids"): string[] {
  if (!Array.isArray(v)) throw new ImmichError(400, `${field}: a list of asset ids`);
  return v.map((x) => {
    const id = typeof x === "string" ? fromImmichId(x, "ast") : null;
    if (!id) throw new ImmichError(400, `${field}: asset ids`);
    return id;
  });
}

/** What Immich answers for each id of a list, in its order; the second time one is named it is a duplicate, or gone. */
export function each(ids: string[], done: Set<string>, refusal: (id: string) => string, again: string) {
  const seen = new Set<string>();
  return ids.map((id) => {
    const error = seen.has(id) ? again : done.has(id) ? null : refusal(id);
    seen.add(id);
    return { id: toImmichId(id), success: error === null, ...(error ? { error } : {}) };
  });
}

export const chunks = <T,>(all: T[], n: number): T[][] => Array.from({ length: Math.ceil(all.length / n) }, (_, i) => all.slice(i * n, i * n + n));

/** DELETE /assets {ids, force}: to the trash, or for good. All of them, or none. */
on(
  "DELETE",
  "/assets",
  signedIn(async (r, u) => {
    const b = await bodyOf(r.request);
    const ids = [...new Set(assetIdsOf(b.ids))];
    const known = await viewAssets(r, u, ids);
    const mine = new Set(await serverLibraries(r, u));
    if (ids.some((id) => !known.has(id) || !(known.get(id)!.ownerId === u.userId || mine.has(known.get(id)!.libraryId)))) throw new ImmichError(400, "Not found or no asset.delete access");
    const go = async (action: "trash" | "delete", of: string[], n: number) => {
      for (const part of chunks(of, n)) await nativeJson(r, u, `/photos/assets:${action}`, sending("POST", { assetIds: part }));
    };
    await go("trash", ids.filter((id) => known.get(id)!.trashedAt === null), 500);
    if (b.force === true) await go("delete", ids, 100);
  }),
);

// ── upload ──────────────────────────────────────────────────────────────────

const NOT_SAID = "00000000-0000-0000-0000-000000000000";

/** What the app is told of a file it sent. */
export function uploadResponse(d: { asset: { id: string }; duplicate: boolean }): Response {
  return immichJson({ id: toImmichId(d.asset.id), status: d.duplicate ? "duplicate" : "created" }, d.duplicate ? 200 : 201);
}

async function uploaded(r: ServerRequest): Promise<{ form: FormData; file: File; headers: Record<string, string> }> {
  const form = await r.request.formData().catch(() => {
    throw new ImmichError(400, "Expected multipart/form-data");
  });
  const file = form.get("assetData") as unknown as File | string | null;
  if (!file || typeof file === "string" || typeof file.stream !== "function") throw new ImmichError(400, "assetData is required");
  const headers: Record<string, string> = { "content-type": file.type || "application/octet-stream" };
  const name = (form.get("filename") as string | null) ?? file.name;
  if (name) headers["x-pixelroll-filename"] = encodeURIComponent(name); // a header holds only Latin-1
  const created = form.get("fileCreatedAt");
  if (typeof created === "string") headers["x-pixelroll-taken-at"] = created;
  return { form, file, headers };
}

on(
  "POST",
  "/assets",
  signedIn(async (r, u) => {
    const { form, file, headers } = await uploaded(r);
    const lib = await uploadLibrary(r, u);
    if (!lib) return immichError(403, "You can look at the photos on this server, but not add to them");
    for (const [field, header] of [["deviceId", "x-pixelroll-device-id"], ["deviceAssetId", "x-pixelroll-device-asset-id"], ["isFavorite", "x-pixelroll-favourite"]] as const) {
      const v = form.get(field);
      if (typeof v === "string" && v) headers[header] = v;
    }
    const visibility = form.get("visibility");
    if (visibility === "locked") throw new ImmichError(400, "The locked folder is only in PixelRoll's web app");
    const video = form.get("livePhotoVideoId");
    if (typeof video === "string" && video) {
      const id = fromImmichId(video, "ast");
      if (!id) throw new ImmichError(400, "livePhotoVideoId: an asset id");
      headers["x-pixelroll-live-video"] = id;
    }
    const res = await nativeFetch(r, u, `/photos/libraries/${lib}/assets`, { method: "POST", body: file.stream(), headers, duplex: "half" } as RequestInit);
    const body = (await res.json().catch(() => null)) as { data?: { asset: { id: string }; duplicate: boolean }; error?: { code?: string; message?: string } } | null;
    if (!res.ok || !body?.data) throw new NativeError(res.status, body?.error?.code ?? "upstream_error", body?.error?.message);
    if (visibility === "archive" && !body.data.duplicate) await nativeJson(r, u, "/photos/assets:update", sending("POST", { assetIds: [body.data.asset.id], visibility }));
    return uploadResponse(body.data);
  }, async (r, v) => {
    const { file, headers } = await uploaded(r);
    const res = await visitFetch(r, v, "/assets", { method: "POST", body: file.stream(), headers, duplex: "half" } as RequestInit);
    if (!res.ok) throw await visitFailure(res);
    // Which photo it became, or was already, is its owner's to know.
    return immichJson({ id: NOT_SAID, status: "created" }, 201);
  }),
);

on(
  "POST",
  "/assets/bulk-upload-check",
  signedIn(async (r, u) => {
    const b = (await r.request.json().catch(() => null)) as { assets?: { id?: unknown; checksum?: unknown }[] } | null;
    const items = (b?.assets ?? []).filter((x) => typeof x.id === "string" && typeof x.checksum === "string").slice(0, 1000) as { id: string; checksum: string }[];
    const lib = await uploadLibrary(r, u);
    if (!lib) return immichJson({ results: items.map((x) => ({ id: x.id, action: "accept" })) });
    const hexes = items.map((x) => base64ToHex(x.checksum));
    const found = await nativeJson<{ found: Record<string, { assetId: string; trashed: boolean }> }>(r, u, `/photos/libraries/${lib}/assets:check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ checksums: hexes.filter(Boolean) }),
    });
    return immichJson({
      results: items.map((x, i) => {
        const hit = hexes[i] ? found.found[hexes[i]!] : undefined;
        return hit ? { id: x.id, action: "reject", reason: "duplicate", assetId: toImmichId(hit.assetId), isTrashed: hit.trashed } : { id: x.id, action: "accept" };
      }),
    });
  }),
);

// ── read ────────────────────────────────────────────────────────────────────

type Kind = "thumbnail" | "original";
const partOf = (r: ServerRequest, kind: Kind) => (kind === "original" ? "original" : ["preview", "fullsize"].includes(r.url.searchParams.get("size") ?? "") ? "preview" : "thumbnail");

/** A file of a photo in a shared link. The native API says whether it is in it, and whether the original may be had. */
async function visitorFile(r: ServerRequest, v: Visitor, part: "thumbnail" | "preview" | "original" | "playback"): Promise<Response> {
  const id = fromImmichId(r.params.id!, "ast");
  if (!id) throw new ImmichError(400, "Not found or no asset.view access");
  const range = r.request.headers.get("range");
  const res = await visitFetch(r, v, `/assets/${id}/${part}`, range ? { headers: { range } } : {});
  if (!res.ok) throw await visitFailure(res);
  const headers = new Headers({ "cache-control": "private, max-age=600", "x-robots-tag": "noindex, nofollow" });
  for (const h of FILE_HEADERS) if (res.headers.has(h)) headers.set(h, res.headers.get(h)!);
  return new Response(res.body, { status: res.status, headers });
}

/** What a player or a download needs to know of a file. */
const FILE_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "content-disposition"];

async function assetFile(r: ServerRequest, u: AppUser, part: "thumbnail" | "preview" | "original" | "playback"): Promise<Response> {
  const holder = part === "playback" ? holderOf(r.params.id!) : null;
  const a = await getAsset(r, u, holder ?? r.params.id!);
  if (!a || (holder && !a.motionInside)) throw new ImmichError(400, `Not found or no asset.${part === "original" ? "download" : "view"} access`);
  const range = r.request.headers.get("range");
  const get = (p: string) => nativeFetch(r, u, `/photos/assets/${a.id}/${p}`, range ? { headers: { range } } : {});
  let res = await get(holder ? "motion" : part);
  if (res.status === 404 && part !== "original" && !holder) res = await get("original");
  if (res.status === 416) return new Response(null, { status: 416, headers: { "content-range": res.headers.get("content-range") ?? "bytes */*" } });
  if (!res.ok) return immichError(res.status === 404 ? 404 : 502, "No copy of this photo is reachable right now");
  const headers = new Headers({ "cache-control": "private, max-age=86400", "content-type": "application/octet-stream" });
  for (const h of FILE_HEADERS) if (res.headers.has(h)) headers.set(h, res.headers.get(h)!);
  return new Response(res.body, { status: res.status, headers });
}

on(
  "GET",
  "/assets/{id}",
  signedIn(async (r, u) => {
    const a = await getAsset(r, u, r.params.id!);
    if (!a) throw new ImmichError(400, "Not found or no asset.read access");
    return { ...assetResponse(a), people: await peopleIn(r, u, r.params.id!) };
  }, async (r, v) => {
    const a = (await visitorAssets(r, v)).find((x) => toImmichId(x.id) === r.params.id);
    if (!a) throw new ImmichError(400, "Not found or no asset.read access");
    return visitorAsset(v, a);
  }),
);
on("GET", "/assets/{id}/thumbnail", signedIn((r, u) => assetFile(r, u, partOf(r, "thumbnail")), (r, v) => visitorFile(r, v, partOf(r, "thumbnail"))));
on("GET", "/assets/{id}/original", signedIn((r, u) => assetFile(r, u, "original"), (r, v) => visitorFile(r, v, "original")));
on("GET", "/assets/{id}/video/playback", signedIn((r, u) => assetFile(r, u, "playback"), (r, v) => visitorFile(r, v, "playback")));

// ── changes ─────────────────────────────────────────────────────────────────

/** "-07:00" of a time as given, or of a zone's name at that time. */
function offsetOf(at: number, zone: string | undefined): string | null {
  if (zone === undefined) return null;
  const fixed = OFFSET_RE.exec(zone);
  if (fixed) return `${fixed[1]}${fixed[2]!.padStart(2, "0")}:${fixed[3] ?? "00"}`;
  if (/^(utc|gmt|z)$/i.test(zone)) return "+00:00";
  try {
    const name = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName")!.value;
    return name.slice(3) || "+00:00";
  } catch {
    throw new ImmichError(400, "timeZone: a time zone");
  }
}
const withOffset = (at: number, offset: string) => localDateTime(at, offset).replace("Z", offset);

/** Immich's changes as the native API's. */
function changesOf(b: Record<string, unknown>): Record<string, unknown> {
  if (b.visibility === "locked") throw new ImmichError(400, "The locked folder is only in PixelRoll's web app");
  if (b.rating === -1) throw new ImmichError(400, "rating: PixelRoll has 1 to 5 stars, or none");
  if ((b.latitude === undefined) !== (b.longitude === undefined)) throw new ImmichError(400, "Latitude and longitude must be provided together");
  const out: Record<string, unknown> = {};
  if (b.isFavorite !== undefined) out.favourite = b.isFavorite;
  if (b.visibility !== undefined && b.visibility !== "hidden") out.visibility = b.visibility;
  if (b.description !== undefined) out.description = b.description || null;
  if (b.rating !== undefined) out.rating = b.rating;
  if (b.latitude !== undefined) out.place = b.latitude === null ? null : { lat: b.latitude, lon: b.longitude };
  if (b.dateTimeOriginal !== undefined) {
    const at = Date.parse(String(b.dateTimeOriginal));
    if (!Number.isFinite(at)) throw new ImmichError(400, "dateTimeOriginal: a date and time");
    const zone = ZONE_RE.exec(String(b.dateTimeOriginal))?.[1];
    out.takenAt = withOffset(at, offsetOf(at, (b.timeZone as string | undefined) ?? (zone === "Z" ? "UTC" : zone)) ?? "+00:00");
  }
  return out;
}

/** Makes a change to these photos, all of which must be this person's to change. */
async function change(r: ServerRequest, u: AppUser, ids: string[], patch: Record<string, unknown>): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  const words = ["takenAt", "place", "description", "rating"].some((k) => patch[k] !== undefined);
  for (const some of chunks(ids, words ? 100 : 500)) await nativeJson(r, u, "/photos/assets:update", sending("POST", { assetIds: some, ...patch }));
}

/** The photos named, if this person may change every one. */
async function changeable(r: ServerRequest, u: AppUser, ids: string[]): Promise<Map<string, FeedAsset>> {
  const [seen, roles] = await Promise.all([viewAssets(r, u, ids), rolesOn(r, u)]);
  const may = (a: FeedAsset | undefined) => a && (roles.get(a.libraryId) ?? "viewer") !== "viewer";
  if (ids.some((id) => !may(seen.get(id)))) throw new ImmichError(400, "Not found or no asset.update access");
  return seen;
}

on("PATCH", "/assets", signedIn(async (r, u) => {
  const b = await bodyOf(r.request);
  const ids = [...new Set(assetIdsOf(b.ids))];
  const seen = await changeable(r, u, ids);
  const patch = changesOf(b);
  if (b.dateTimeRelative !== undefined || (b.timeZone !== undefined && b.dateTimeOriginal === undefined)) {
    const by = Number(b.dateTimeRelative ?? 0);
    if (!Number.isInteger(by)) throw new ImmichError(400, "dateTimeRelative: minutes");
    if (ids.length > 200) throw new ImmichError(400, "Move the times of up to 200 photos at once");
    // Each has a time of its own.
    for (const id of ids) {
      const a = seen.get(id)!;
      const at = a.takenAt + by * 60_000;
      await change(r, u, [id], { ...patch, takenAt: withOffset(at, offsetOf(at, b.timeZone as string | undefined) ?? a.tz ?? "+00:00") });
    }
    return;
  }
  await change(r, u, ids, patch);
}));

on("PATCH", "/assets/{id}", signedIn(async (r, u) => {
  const id = fromImmichId(r.params.id!, "ast");
  if (!id) throw new ImmichError(400, "Not found or no asset.update access");
  const a = (await changeable(r, u, [id])).get(id)!;
  const b = await bodyOf(r.request);
  if (b.livePhotoVideoId !== undefined && b.livePhotoVideoId !== syncAsset(a).livePhotoVideoId) throw new ImmichError(400, "PixelRoll pairs live photos itself, when they are uploaded");
  await change(r, u, [id], changesOf(b));
  return { ...assetResponse((await viewAssets(r, u, [id])).get(id)!), people: await peopleIn(r, u, r.params.id!) };
}));

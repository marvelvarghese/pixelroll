import type { PhotoTag, SharedAsset } from "@saas/contracts/photos";
import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import type { AppUser } from "./auth.js";
import { userUuid } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, ImmichError, immichError, immichJson } from "./http.js";
import { NativeError, nativeFetch, nativeJson, sending, serverLibraries, uploadLibrary } from "./native.js";
import { on, type ServerRequest } from "./surface.js";
import { visitFailure, visitFetch, visitorAssets, type Visitor } from "./visitor.js";

// PX-20: assets: upload, read, thumbnails and originals, bulk-upload-check,
// and the timeline. Native ids (`ast_<ULID>`) go on the wire as UUIDs.

export interface FeedAsset {
  id: string; ownerId: string; libraryId: string; checksumSha1: string; kind: string; mime: string; sizeBytes: number; originalName: string | null;
  takenAt: number; tz: string | null; width: number | null; height: number | null; durationMs: number | null; exif: Record<string, unknown> | null;
  geo: { lat: number; lon: number } | null; favourite: boolean; visibility: string; trashedAt: number | null; createdAt: number; updatedAt: number;
  /** The video of a live photo, where it is a file of its own. */
  motionAssetId?: string | null;
  /** With one photo or some, not in the feed. */
  tags?: PhotoTag[];
  stack?: { id: string; primaryAssetId: string; count: number } | null;
  place?: { city: string; state: string | null; country: string } | null;
}

/** A tag as the app knows it: under another, if that is a tag too. */
export function tagWire(t: PhotoTag, all: PhotoTag[]) {
  const parts = t.name.split("/");
  const parent = parts.length > 1 ? all.find((x) => x.name.toLowerCase() === parts.slice(0, -1).join("/").toLowerCase()) : undefined;
  return { id: toImmichId(t.id), ...(parent ? { parentId: toImmichId(parent.id) } : {}), name: parts.at(-1)!, value: t.name, createdAt: t.createdAt, updatedAt: t.createdAt, ...(t.color ? { color: t.color } : {}) };
}

const iso = (ms: number) => new Date(ms).toISOString();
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
const TZ_RE = /^([+-])(\d{2}):(\d{2})$/;
const MONTH_RE = /^(\d{4}-\d{2})/;

export function localDateTime(takenAt: number, tz: string | null): string {
  const m = tz ? TZ_RE.exec(tz) : null;
  const offset = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60_000 : 0;
  return iso(takenAt + offset);
}

export function syncAsset(a: FeedAsset) {
  return {
    id: toImmichId(a.id), ownerId: userUuid(a.ownerId), originalFileName: a.originalName ?? `${a.id}`, thumbhash: null,
    checksum: hexToBase64(a.checksumSha1), fileCreatedAt: iso(a.takenAt), fileModifiedAt: iso(a.takenAt), localDateTime: localDateTime(a.takenAt, a.tz),
    createdAt: iso(a.createdAt), type: a.kind === "video" ? "VIDEO" : "IMAGE", deletedAt: a.trashedAt ? iso(a.trashedAt) : null, isFavorite: a.favourite,
    visibility: a.visibility, duration: a.durationMs, livePhotoVideoId: a.motionAssetId ? toImmichId(a.motionAssetId) : null, stackId: a.stack ? toImmichId(a.stack.id) : null, libraryId: null, width: a.width, height: a.height, isEdited: false,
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
    focalLength: n("focalLength"), city: a.place?.city ?? null, state: a.place?.state ?? null, country: a.place?.country ?? null, description: str("description") ?? "", projectionType: null, rating: n("rating"), profileDescription: null, fps: null,
  };
}

export function assetResponse(a: FeedAsset) {
  const s = syncAsset(a);
  return {
    ...s, updatedAt: iso(a.updatedAt), originalPath: `/library/${s.id}`, originalMimeType: a.mime, isArchived: a.visibility === "archive", isTrashed: a.trashedAt !== null,
    isOffline: false, hasMetadata: true,
    exifInfo: syncExif(a), tags: (a.tags ?? []).map((t) => tagWire(t, a.tags!)), stack: a.stack ? { id: toImmichId(a.stack.id), primaryAssetId: toImmichId(a.stack.primaryAssetId), assetCount: a.stack.count } : null, people: [], duplicateId: null, owner: undefined,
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
    for (const [id, a] of Object.entries(assets)) out.set(id, a);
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
    const res = await nativeFetch(r, u, `/photos/libraries/${lib}/assets`, { method: "POST", body: file.stream(), headers, duplex: "half" } as RequestInit);
    const body = (await res.json().catch(() => null)) as { data?: { asset: { id: string }; duplicate: boolean }; error?: { code?: string; message?: string } } | null;
    if (!res.ok || !body?.data) throw new NativeError(res.status, body?.error?.code ?? "upstream_error", body?.error?.message);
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
  for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "content-disposition"]) if (res.headers.has(h)) headers.set(h, res.headers.get(h)!);
  return new Response(res.body, { status: res.status, headers });
}

async function assetFile(r: ServerRequest, u: AppUser, kind: Kind): Promise<Response> {
  const a = await getAsset(r, u, r.params.id!);
  if (!a) return immichError(404, "Asset not found");
  const part = partOf(r, kind);
  let res = await nativeFetch(r, u, `/photos/assets/${a.id}/${part}`);
  if (res.status === 404 && part !== "original") res = await nativeFetch(r, u, `/photos/assets/${a.id}/original`);
  if (!res.ok) return immichError(res.status === 404 ? 404 : 502, "No copy of this photo is reachable right now");
  return new Response(res.body, { headers: { "content-type": res.headers.get("content-type") ?? "application/octet-stream", "cache-control": "private, max-age=86400" } });
}

on(
  "GET",
  "/assets/{id}",
  signedIn(async (r, u) => {
    const a = await getAsset(r, u, r.params.id!);
    return a ? assetResponse(a) : immichError(404, "Asset not found");
  }, async (r, v) => {
    const a = (await visitorAssets(r, v)).find((x) => toImmichId(x.id) === r.params.id);
    if (!a) throw new ImmichError(400, "Not found or no asset.read access");
    return visitorAsset(v, a);
  }),
);
on("GET", "/assets/{id}/thumbnail", signedIn((r, u) => assetFile(r, u, "thumbnail"), (r, v) => visitorFile(r, v, partOf(r, "thumbnail"))));
on("GET", "/assets/{id}/original", signedIn((r, u) => assetFile(r, u, "original"), (r, v) => visitorFile(r, v, "original")));
on("GET", "/assets/{id}/video/playback", signedIn((r, u) => assetFile(r, u, "original"), (r, v) => visitorFile(r, v, "playback")));

// ── timeline ────────────────────────────────────────────────────────────────

/** The month a photo is under: the one it was where it was taken. */
const monthOf = (a: FeedAsset) => localDateTime(a.takenAt, a.tz).slice(0, 7);
const bucketsWire = (months: Map<string, number>) => [...months].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([b, count]) => ({ timeBucket: `${b}-01`, count }));

function bucketWire(assets: FeedAsset[]): Response {
  return immichJson({
    id: assets.map((a) => toImmichId(a.id)),
    ownerId: assets.map((a) => userUuid(a.ownerId)),
    isImage: assets.map((a) => a.kind !== "video"),
    isFavorite: assets.map((a) => a.favourite),
    isTrashed: assets.map((a) => a.trashedAt !== null),
    visibility: assets.map((a) => a.visibility),
    fileCreatedAt: assets.map((a) => iso(a.takenAt)),
    createdAt: assets.map((a) => iso(a.createdAt)),
    localOffsetHours: assets.map((a) => {
      const m = a.tz ? TZ_RE.exec(a.tz) : null;
      return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) + Number(m[3]) / 60) : 0;
    }),
    duration: assets.map((a) => (a.durationMs ? String(a.durationMs) : null)),
    ratio: assets.map((a) => (a.width && a.height ? a.width / a.height : 1)),
    thumbhash: assets.map(() => null),
    livePhotoVideoId: assets.map(() => null),
    projectionType: assets.map(() => null),
    latitude: assets.map((a) => a.geo?.lat ?? null),
    longitude: assets.map((a) => a.geo?.lon ?? null),
    city: assets.map(() => null),
    country: assets.map(() => null),
  });
}

on(
  "GET",
  "/timeline/buckets",
  signedIn(async (r, u) => {
    const out = new Map<string, number>();
    for (const lib of await serverLibraries(r, u)) {
      for (const b of await nativeJson<{ bucket: string; count: number }[]>(r, u, `/photos/libraries/${lib}/buckets`)) out.set(b.bucket, (out.get(b.bucket) ?? 0) + b.count);
    }
    return bucketsWire(out);
  }, async (r, v) => {
    const out = new Map<string, number>();
    for (const a of await visitorAssets(r, v)) out.set(monthOf(asFeed(v, a)), (out.get(monthOf(asFeed(v, a))) ?? 0) + 1);
    return bucketsWire(out);
  }),
);

on(
  "GET",
  "/timeline/bucket",
  signedIn(async (r, u) => {
    const tb = r.url.searchParams.get("timeBucket") ?? "";
    const month = MONTH_RE.exec(tb)?.[1];
    if (!month) return immichError(400, "timeBucket is required");
    const ids: string[] = [];
    for (const lib of await serverLibraries(r, u)) {
      let cursor: string | undefined;
      do {
        const res = await nativeFetch(r, u, `/photos/libraries/${lib}/buckets/${month}${cursor ? `?cursor=${cursor}` : ""}`);
        const page = (await res.json()) as { data: { id: string }[]; meta: { cursor: string | null } };
        ids.push(...page.data.map((a) => a.id));
        cursor = page.meta.cursor ?? undefined;
      } while (cursor && ids.length < 5000);
    }
    const assets: FeedAsset[] = [];
    const libs = await serverLibraries(r, u);
    for (let i = 0; i < ids.length; i += 100) {
      for (const lib of libs) {
        const v = await nativeJson<{ assets: Record<string, FeedAsset> }>(r, u, `/photos/libraries/${lib}/assets:view?ids=${ids.slice(i, i + 100).join(",")}`);
        assets.push(...Object.values(v.assets));
      }
    }
    assets.sort((a, b) => b.takenAt - a.takenAt);
    return bucketWire(assets);
  }, async (r, v) => {
    const month = MONTH_RE.exec(r.url.searchParams.get("timeBucket") ?? "")?.[1];
    if (!month) throw new ImmichError(400, "timeBucket is required");
    return bucketWire((await visitorAssets(r, v)).map((a) => asFeed(v, a)).filter((a) => monthOf(a) === month));
  }),
);

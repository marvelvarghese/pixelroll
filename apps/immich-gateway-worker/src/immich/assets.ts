import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import type { AppUser } from "./auth.js";
import { userUuid } from "./auth.js";
import { signedIn } from "./groups.js";
import { immichError, immichJson } from "./http.js";
import { NativeError, nativeFetch, nativeJson, serverLibraries, uploadLibrary } from "./native.js";
import { on, onMatch, type ServerRequest } from "./surface.js";

// PX-20: assets: upload, read, thumbnails and originals, bulk-upload-check,
// and the timeline. Native ids (`ast_<ULID>`) go on the wire as UUIDs.

export interface FeedAsset {
  id: string; ownerId: string; libraryId: string; checksumSha1: string; kind: string; mime: string; sizeBytes: number; originalName: string | null;
  takenAt: number; tz: string | null; width: number | null; height: number | null; durationMs: number | null; exif: Record<string, unknown> | null;
  geo: { lat: number; lon: number } | null; favourite: boolean; visibility: string; trashedAt: number | null; createdAt: number; updatedAt: number;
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
    visibility: a.visibility, duration: a.durationMs, livePhotoVideoId: null, stackId: null, libraryId: null, width: a.width, height: a.height, isEdited: false,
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
    focalLength: n("focalLength"), city: null, state: null, country: null, description: null, projectionType: null, rating: null, profileDescription: null, fps: null,
  };
}

export function assetResponse(a: FeedAsset) {
  const s = syncAsset(a);
  return {
    ...s, updatedAt: iso(a.updatedAt), originalPath: `/library/${s.id}`, originalMimeType: a.mime, isArchived: a.visibility === "archive", isTrashed: a.trashedAt !== null,
    isOffline: false, hasMetadata: a.exif !== null, duration: a.durationMs ? `${Math.floor(a.durationMs / 3_600_000)}:${String(Math.floor(a.durationMs / 60_000) % 60).padStart(2, "0")}:${String(((a.durationMs / 1000) % 60).toFixed(3)).padStart(6, "0")}` : "0:00:00.00000",
    exifInfo: syncExif(a), tags: [], people: [], duplicateId: null, owner: undefined,
  };
}

function nativeFail(err: unknown): Response {
  if (err instanceof NativeError) {
    if (err.code === "no_connections") return immichError(400, "This server has no storage yet. Ask its owner to add storage in PixelRoll.");
    if (err.status === 404) return immichError(404, "Not found");
    if (err.status === 413) return immichError(413, "File too large", { "x-pixelroll-upload-hint": "/v1/storage/uploads" });
    if (err.status === 415) return immichError(400, "Unsupported file type");
  }
  return immichError(500, "The photo could not be stored");
}

/** Fetch one asset's state through the native feed's asset view. */
async function getAsset(r: ServerRequest, u: AppUser, immichId: string): Promise<FeedAsset | null> {
  const id = fromImmichId(immichId, "ast");
  if (!id) return null;
  try {
    const a = await nativeJson<{ id: string; libraryId: string }>(r, u, `/photos/assets/${id}`);
    const libs = await serverLibraries(r, u);
    if (!libs.includes(a.libraryId)) return null;
    const page = await nativeJson<{ assets: Record<string, FeedAsset> }>(r, u, `/photos/libraries/${a.libraryId}/assets:view?ids=${id}`);
    return page.assets[id] ?? null;
  } catch {
    return null;
  }
}

// ── upload ──────────────────────────────────────────────────────────────────

on(
  "POST",
  "/assets",
  signedIn(async (r, u) => {
    let form: FormData;
    try {
      form = await r.request.formData();
    } catch {
      return immichError(400, "Expected multipart/form-data");
    }
    const entry = form.get("assetData") as unknown;
    if (!entry || typeof entry === "string" || typeof (entry as Blob).stream !== "function") return immichError(400, "assetData is required");
    const file = entry as File;
    const lib = await uploadLibrary(r, u);
    if (!lib) return immichError(403, "You can look at the photos on this server, but not add to them");
    const headers: Record<string, string> = { "content-type": file.type || "application/octet-stream" };
    const name = (form.get("filename") as string | null) ?? file.name;
    if (name) headers["x-pixelroll-filename"] = encodeURIComponent(name); // a header holds only Latin-1
    const created = form.get("fileCreatedAt");
    if (typeof created === "string") headers["x-pixelroll-taken-at"] = created;
    for (const [field, header] of [["deviceId", "x-pixelroll-device-id"], ["deviceAssetId", "x-pixelroll-device-asset-id"], ["isFavorite", "x-pixelroll-favourite"]] as const) {
      const v = form.get(field);
      if (typeof v === "string" && v) headers[header] = v;
    }
    const res = await nativeFetch(r, u, `/photos/libraries/${lib}/assets`, { method: "POST", body: file.stream(), headers, duplex: "half" } as RequestInit);
    const body = (await res.json().catch(() => null)) as { data?: { asset: { id: string }; duplicate: boolean }; error?: { code?: string } } | null;
    if (!res.ok || !body?.data) return nativeFail(new NativeError(res.status, body?.error?.code ?? "upstream_error"));
    return immichJson({ id: toImmichId(body.data.asset.id), status: body.data.duplicate ? "duplicate" : "created" }, body.data.duplicate ? 200 : 201);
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

const ASSET_PATH_RE = /^\/assets\/([0-9a-f-]{36})(?:\/(thumbnail|original|video\/playback))?$/;

async function assetRoute(r: ServerRequest, u: AppUser): Promise<Response> {
  const m = ASSET_PATH_RE.exec(r.path)!;
  const a = await getAsset(r, u, m[1]!);
  if (!a) return immichError(404, "Asset not found");
  if (!m[2]) return immichJson(assetResponse(a));
  const size = r.url.searchParams.get("size");
  const part = m[2] === "thumbnail" ? (size === "preview" || size === "fullsize" ? "preview" : "thumbnail") : "original";
  let res = await nativeFetch(r, u, `/photos/assets/${a.id}/${part}`);
  if (res.status === 404 && part !== "original") res = await nativeFetch(r, u, `/photos/assets/${a.id}/original`);
  if (!res.ok) return immichError(res.status === 404 ? 404 : 502, "No copy of this photo is reachable right now");
  return new Response(res.body, { headers: { "content-type": res.headers.get("content-type") ?? "application/octet-stream", "cache-control": "private, max-age=86400" } });
}

onMatch("GET", (p) => ASSET_PATH_RE.test(p), signedIn(assetRoute));

// ── timeline ────────────────────────────────────────────────────────────────

on(
  "GET",
  "/timeline/buckets",
  signedIn(async (r, u) => {
    const out = new Map<string, number>();
    for (const lib of await serverLibraries(r, u)) {
      for (const b of await nativeJson<{ bucket: string; count: number }[]>(r, u, `/photos/libraries/${lib}/buckets`)) out.set(b.bucket, (out.get(b.bucket) ?? 0) + b.count);
    }
    return immichJson([...out].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([b, count]) => ({ timeBucket: `${b}-01`, count })));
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
  }),
);

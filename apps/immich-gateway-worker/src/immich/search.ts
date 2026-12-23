import type { AiSearchHit } from "@saas/contracts/photos-ai";
import type { AppUser } from "./auth.js";
import { assetResponse, type FeedAsset } from "./assets.js";
import { signedIn } from "./groups.js";
import { immichError, immichJson } from "./http.js";
import { NativeError, nativeFetch, nativeJson, serverLibraries } from "./native.js";
import { on, type ServerRequest } from "./surface.js";

// The app's search for text in photos (PXI-7): `POST /search/metadata` with
// `ocr`, narrowed by the filters a photo itself answers. The other filters
// (places, cameras, albums, tags) are the immich-server epic's (PXK) and are
// refused rather than ignored: a list that quietly left one out would be wrong.
// Smart search is not built, and says so as Immich does when it is off.

on("POST", "/search/smart", signedIn(() => immichError(400, "Smart search is not enabled")));

const HANDLED = new Set(["ocr", "type", "isFavorite", "takenAfter", "takenBefore", "visibility", "page", "size", "order", "withExif", "withPeople", "withStacked", "withDeleted"]);
/** Nothing to filter by: how the app says "any". */
const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || v === false || (Array.isArray(v) && v.length === 0);
const MOST = 5000;

/** Every photo that says these words, newest first in each library. */
async function idsWithText(r: ServerRequest, u: AppUser, lib: string, text: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const q = new URLSearchParams({ q: text, in: "ocr", limit: "200", ...(cursor ? { cursor } : {}) });
    const res = await nativeFetch(r, u, `/photos/libraries/${lib}/ai/search?${q}`);
    // A library this person is not in has nothing for them; any other failure is one, not fewer photos.
    if (res.status === 404) return ids;
    if (!res.ok) throw new NativeError(res.status, "upstream_error");
    const page = (await res.json()) as { data: AiSearchHit[]; meta: { cursor: string | null } };
    ids.push(...page.data.map((h) => h.assetId));
    cursor = page.meta.cursor;
  } while (cursor && ids.length < MOST);
  return ids;
}

on(
  "POST",
  "/search/metadata",
  signedIn(async (r, u) => {
    const b = ((await r.request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const text = typeof b.ocr === "string" ? b.ocr.trim() : "";
    const unknown = Object.keys(b).filter((k) => !HANDLED.has(k) && !isEmpty(b[k]));
    if (!text || unknown.length) return immichError(400, unknown.length ? `This server cannot search by ${unknown.join(", ")} yet` : "This server can only search for text in photos so far");
    const size = Number.isInteger(b.size) ? Math.min(Math.max(b.size as number, 1), 1000) : 250;
    const page = Number.isInteger(b.page) ? Math.max(b.page as number, 1) : 1;
    const after = typeof b.takenAfter === "string" ? Date.parse(b.takenAfter) : -Infinity;
    const before = typeof b.takenBefore === "string" ? Date.parse(b.takenBefore) : Infinity;
    if (Number.isNaN(after) || Number.isNaN(before)) return immichError(400, "takenAfter and takenBefore are dates");

    const found: FeedAsset[] = [];
    for (const lib of await serverLibraries(r)) {
      const ids = await idsWithText(r, u, lib, text);
      for (let i = 0; i < ids.length; i += 100) {
        const v = await nativeJson<{ assets: Record<string, FeedAsset> }>(r, u, `/photos/libraries/${lib}/assets:view?ids=${ids.slice(i, i + 100).join(",")}`);
        found.push(...Object.values(v.assets));
      }
    }
    const visibility = typeof b.visibility === "string" ? b.visibility : "timeline";
    const kept = found
      .filter((a) => a.visibility === visibility && a.takenAt >= after && a.takenAt <= before && (b.isFavorite !== true || a.favourite) && (typeof b.type !== "string" || b.type === (a.kind === "video" ? "VIDEO" : "IMAGE")))
      .sort((x, y) => (b.order === "asc" ? x.takenAt - y.takenAt : y.takenAt - x.takenAt) || (x.id < y.id ? 1 : -1));
    const items = kept.slice((page - 1) * size, page * size);
    const next = kept.length > page * size ? String(page + 1) : null;
    return immichJson({ assets: { count: items.length, items: items.map(assetResponse), nextCursor: null, nextPage: next } });
  }),
);

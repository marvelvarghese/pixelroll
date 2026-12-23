import type { DownloadPlan } from "@saas/contracts/photos";
import { toImmichId } from "@saas/contracts/immich-ids";
import { openAlbum } from "./albums.js";
import { assetIdsOf, assetResponse, chunks, viewAssets } from "./assets.js";
import { userIdOf, type AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, ImmichError } from "./http.js";
import { nativeFetch, nativeJson, NativeError, sending } from "./native.js";
import { find } from "./search.js";
import { on, type ServerRequest } from "./surface.js";
import { visitFailure, visitFetch, visitorAssets, type Visitor } from "./visitor.js";

// The trash, downloads and folders (PXK-7), on the native ones.

// ── the trash ───────────────────────────────────────────────────────────────

/** The native API does a hundred or five hundred at a time, and says when there are more. */
async function all(r: ServerRequest, u: AppUser, action: "empty" | "restore"): Promise<{ count: number }> {
  let count = 0;
  for (let i = 0; i < 200; i++) {
    const n = await nativeJson<{ changed: number; more: boolean }>(r, u, `/photos/trash:${action}`, { method: "POST" });
    count += n.changed;
    if (!n.more || n.changed === 0) break;
  }
  return { count };
}
on("POST", "/trash/empty", signedIn((r, u) => all(r, u, "empty")));
on("POST", "/trash/restore", signedIn((r, u) => all(r, u, "restore")));

on("POST", "/trash/restore/assets", signedIn(async (r, u) => {
  const ids = [...new Set(assetIdsOf((await bodyOf(r.request)).ids))];
  if (ids.length === 0) return { count: 0 };
  const seen = await viewAssets(r, u, ids);
  if (seen.size !== ids.length) throw new ImmichError(400, "Not found or no asset.delete access");
  let count = 0;
  for (const some of chunks(ids, 500)) count += (await nativeJson<{ changed: string[] }>(r, u, "/photos/assets:restore", sending("POST", { assetIds: some }))).changed.length;
  return { count };
}));

// ── downloads ───────────────────────────────────────────────────────────────

const info = (archives: { sizeBytes: number; assetIds: string[] }[]) => ({ totalSize: archives.reduce((n, a) => n + a.sizeBytes, 0), archives: archives.map((a) => ({ size: a.sizeBytes, assetIds: a.assetIds.map(toImmichId) })) });

/** A visitor's archives are the link's own: all it shows, split as the native API splits it. */
async function visitorArchives(r: ServerRequest, v: Visitor): Promise<{ sizeBytes: number; assetIds: string[] }[]> {
  const res = await visitFetch(r, v, "/archives");
  if (!res.ok) throw await visitFailure(res);
  const { data } = (await res.json()) as { data: { count: number; sizeBytes: number }[] };
  const ids = (await visitorAssets(r, v)).map((a) => a.id);
  let at = 0;
  return data.map((a) => ({ sizeBytes: a.sizeBytes, assetIds: ids.slice(at, (at += a.count)) }));
}

on(
  "POST",
  "/download/info",
  signedIn(
    async (r, u) => {
      const b = await bodyOf(r.request);
      let what: Record<string, unknown>;
      if (b.assetIds !== undefined) {
        const ids = [...new Set(assetIdsOf(b.assetIds, "assetIds"))];
        if (ids.length === 0) return { totalSize: 0, archives: [] };
        if ((await viewAssets(r, u, ids)).size !== ids.length) throw new ImmichError(400, "Not found or no asset.download access");
        what = { assetIds: ids };
      } else if (b.albumId !== undefined) what = { albumId: (await openAlbum(r, u, "album.download", "viewer", b.albumId)).id };
      else if (b.userId !== undefined) {
        if (userIdOf(String(b.userId)) !== u.userId) throw new ImmichError(400, "Not found or no timeline.download access");
        const mine = await find(r, u, { visibility: "timeline" }, 10_000);
        if (mine.length === 0) return { totalSize: 0, archives: [] };
        what = { assetIds: mine.map((a) => a.id) };
      } else throw new ImmichError(400, "assetIds, albumId, or userId is required");
      return info((await nativeJson<DownloadPlan>(r, u, "/photos/downloads:plan", sending("POST", what))).archives);
    },
    async (r, v) => info(await visitorArchives(r, v)),
  ),
);

const zip = (res: Response) => {
  const headers = new Headers({ "content-type": "application/octet-stream", "cache-control": "no-store" });
  for (const h of ["content-length", "content-disposition"]) if (res.headers.has(h)) headers.set(h, res.headers.get(h)!);
  return new Response(res.body, { headers });
};

on(
  "POST",
  "/download/archive",
  signedIn(
    async (r, u) => {
      const b = await bodyOf(r.request);
      const ids = [...new Set(assetIdsOf(b.assetIds, "assetIds"))];
      if (ids.length === 0 || (await viewAssets(r, u, ids)).size !== ids.length) throw new ImmichError(400, "Not found or no asset.download access");
      const res = await nativeFetch(r, u, "/photos/downloads:archive", sending("POST", { assetIds: ids, ...(typeof b.archiveName === "string" ? { name: b.archiveName } : {}) }));
      if (res.ok) return zip(res);
      const e = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      throw new NativeError(res.status, e?.error?.code ?? "upstream_error", e?.error?.message);
    },
    async (r, v) => {
      const ids = assetIdsOf((await bodyOf(r.request)).assetIds, "assetIds");
      const n = (await visitorArchives(r, v)).findIndex((a) => a.assetIds.length === ids.length && a.assetIds.every((id) => ids.includes(id)));
      if (n < 0) throw new ImmichError(400, "Ask for an archive as /download/info lists it, or for one photo at a time");
      const res = await visitFetch(r, v, `/archives/${n + 1}`);
      if (!res.ok) throw await visitFailure(res);
      return zip(res);
    },
  ),
);

// ── folders ─────────────────────────────────────────────────────────────────

on("GET", "/view/folder/unique-paths", signedIn((r, u) => nativeJson<string[]>(r, u, "/photos/folders:paths")));
on("GET", "/view/folder", signedIn(async (r, u) => {
  const path = r.url.searchParams.get("path");
  if (path === null) throw new ImmichError(400, "path is required");
  // Someone who writes "/Camera/" means the folder we call "Camera".
  const folder = path.split("/").filter(Boolean).join("/");
  return folder ? (await find(r, u, { visibility: "timeline", folder }, 10_000)).map(assetResponse) : [];
}));


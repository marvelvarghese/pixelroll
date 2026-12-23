import type { FolderView } from "@saas/contracts/photos";
import { AssetQuery } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { badCursor, cursorAfter, open, openLibrary, pageResponse, readCursor } from "./open.js";

// A library by folder (PXA-12): the folder a photo was in when it came
// (`x-pixelroll-folder`, which an import and a folder's upload send), or else
// the month it is filed under on the user's storage.
//
//   GET …/photos/libraries/{lib}/folders   ?path=Camera/2023&cursor=

export const FOLDERS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/folders$/;
export const FOLDER_PATHS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/folders:paths$/;
const PAGE = 200;

/** GET …/photos/folders:paths: every folder of this person's libraries with a photo in it. */
export async function handleFolderPaths(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  return successResponse(await new AssetQuery(env, o.ctx).folderPaths({ userId: actorId, libraryIds: [...o.viewer.libraries.keys()], visibility: "timeline" }), requestId);
}

/** A path as we keep it: no slash at either end, no empty, "." or ".." parts. */
export function folderPath(raw: string | null): string | null {
  let path = raw ?? "";
  try {
    path = decodeURIComponent(path);
  } catch {
    // Sent as it is, with a % in it.
  }
  const parts = path.split(/[/\\]/).map((p) => p.replace(/[\u0000-\u001f\u007f]/g, "").trim()).filter((p) => p && p !== "." && p !== "..");
  return [...parts.join("/")].slice(0, 400).join("") || null;
}

export async function handleFolders(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const q = new URL(request.url).searchParams;
  const path = q.get("path") ?? "";
  if (path.length > 1000) return errorResponse("validation_failed", "path: up to 1,000 characters", 400, requestId);
  const after = readCursor(q.get("cursor"));
  if (after === "bad") return badCursor(requestId);
  const query = new AssetQuery(env, o.ctx);
  const mine = { userId: actorId, libraryIds: [lib], visibility: "timeline" as const };
  const [folders, rows] = await Promise.all([after ? [] : query.folders(mine, path), path ? query.page<AssetRow>({ ...mine, folder: path }, { order: "desc", limit: PAGE, after }) : []]);
  const data: FolderView = { path, folders: folders.map((f) => ({ name: f.name, path: path ? `${path}/${f.name}` : f.name, count: f.n })), assets: await assetViews(o.s, rows, o.viewer) };
  return pageResponse(data, cursorAfter(rows, PAGE), requestId);
}

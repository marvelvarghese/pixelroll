import { controlScope, indexScope, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { errorResponse } from "../http.js";

// Who may do what with a library's AI. A library is its members', not the
// workspace's: running the workspace does not let anyone send its photos to a
// model, or see what a model found in them. A person who is not a member gets
// the same answer as for a library that does not exist.

export type LibraryRole = "owner" | "editor" | "viewer";
/** see: any member. edit: more than a viewer. own: decides where its photos go. */
export type LibraryNeed = "see" | "edit" | "own";

const ENOUGH: Record<LibraryNeed, LibraryRole[]> = { see: ["owner", "editor", "viewer"], edit: ["owner", "editor"], own: ["owner"] };

export async function refuseLibrary(env: Env, ctx: TenantContext, libraryId: string, need: LibraryNeed, requestId: string, what = "library"): Promise<Response | null> {
  const m = env.LIBRARY_SCOPE && !env.LIBRARY_SCOPE.includes(libraryId) ? null : await controlScope(env, ctx).first<{ role: LibraryRole }>("photos_library_member", { library_id: libraryId, user_id: ctx.actorId }, { columns: ["role"] });
  if (!m) return errorResponse("not_found", `No such ${what}`, 404, requestId);
  if (ENOUGH[need].includes(m.role)) return null;
  return errorResponse("forbidden", need === "own" ? "Only the owner of this library can decide about its AI" : "You can look at this library, but not change it", 403, requestId);
}

/** May this person see what is known of a photo? A locked one is its owner's alone. */
export async function refuseAsset(env: Env, ctx: TenantContext, assetId: string, requestId: string): Promise<Response | null> {
  const a = await indexScope(env, ctx).first<{ library_id: string; owner_id: string; visibility: string }>("photos_asset", { id: assetId }, { columns: ["library_id", "owner_id", "visibility"] });
  if (!a || (a.visibility === "locked" && a.owner_id !== ctx.actorId)) return errorResponse("not_found", "No such asset", 404, requestId);
  return refuseLibrary(env, ctx, a.library_id, "see", requestId, "asset");
}

import type { RepairItem, RepairQueue, RepairReason } from "@saas/contracts/placement";
import { indexScope, readableAssets, repairCounts, viewerOf } from "@saas/photos-db";
import { tenant, type Actor } from "./connections.js";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";

// GET …/storage/repairs?reason=&cursor= (placement design §2; PXP-5): photos
// without the copies they should have, most urgent first, and why. It names
// photos, so only of the libraries the person asking is in; the counts are of
// the whole workspace.

export const REPAIRS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/repairs$/;
const PAGE = 100;
const CURSOR_RE = /^(\d{1,3})\.(ast_[0-9A-HJKMNP-TV-Z]{26})$/;
const REASON_RE = /^[a-z_]{1,40}$/;

export async function handleRepairs(request: Request, env: Env, org: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const q = new URL(request.url).searchParams;
  const [reason, given] = [q.get("reason"), q.get("cursor")];
  const after = given === null ? null : CURSOR_RE.exec(given);
  if ((given !== null && !after) || (reason !== null && !REASON_RE.test(reason))) return errorResponse("validation_failed", "reason: one of the queue's reasons; cursor: from the page before", 400, requestId);
  const viewer = await viewerOf(env, ctx);
  const libraries = [...viewer.libraries.keys()];
  const [rows, counts] = await Promise.all([
    indexScope(env, ctx).select<{ asset_id: string; library_id: string; risk: number; held: number; missing: number; reason: RepairReason; attempts: number; not_before: number }>(
      "photos_repair",
      { library_id: { in: libraries }, ...(reason ? { reason } : {}) },
      { orderBy: [["risk", "asc"], ["asset_id", "asc"]], limit: PAGE, ...(after ? { past: { columns: ["risk", "asset_id"], values: [Number(after[1]), after[2]!], going: "up" as const } } : {}) },
    ),
    repairCounts(env, ctx),
  ]);
  // Someone's locked photo is theirs alone, even as an id in a list.
  const seen = new Set((await readableAssets<{ id: string }>(env, ctx, viewer, rows.map((r) => r.asset_id))).map((a) => a.id));
  const now = Date.now();
  const data: RepairQueue = {
    items: rows.filter((r) => seen.has(r.asset_id)).map((r): RepairItem => ({ assetId: r.asset_id, libraryId: r.library_id, held: r.held, missing: r.missing, reason: r.reason, attempts: r.attempts, nextTryAt: r.not_before > now ? new Date(r.not_before).toISOString() : null })),
    counts,
  };
  const last = rows.length === PAGE ? rows.at(-1)! : null;
  return Response.json({ data, meta: { requestId, cursor: last && `${last.risk}.${last.asset_id}` } });
}

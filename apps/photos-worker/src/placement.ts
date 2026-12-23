import { controlScope, type IndexScope, type TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { wakeKeeper, type StoreResult } from "./storage-client.js";

// What photos-worker tells placement (placement design §1; PXP-15). The keeper
// in storage-hub-worker sees to a photo's copies; a photo it should look at is
// put in the repair queue in the batch that changes the photo.

/** Most urgent first. A photo to be looked at is put where one with a lost copy would be, and then where it belongs. */
const CHECK_RISK = 25;

/**
 * Photos whose policy may now say something else: a favourite, one in or out of
 * an album. Nothing where the workspace has no policies: by role, all are alike.
 */
export async function recheck(env: Env, ctx: TenantContext, s: IndexScope, assets: { id: string; library_id: string }[], now: number): Promise<D1PreparedStatement[]> {
  if (assets.length === 0 || (await controlScope(env, ctx).count("storage_policy")) === 0) return [];
  return [s.insertManyStatement("photos_repair", assets.map((a) => ({ asset_id: a.id, library_id: a.library_id, risk: CHECK_RISK, reason: "check", updated_at: now })), { skip: true }), s.updateStatement("photos_repair", { asset_id: { in: assets.map((a) => a.id) } }, { not_before: 0, updated_at: now })];
}

/** Of the albums a photo is in, those that a policy names. The others decide nothing, and there can be hundreds. */
export async function albumsThatCount(env: Env, ctx: TenantContext, s: IndexScope, assetId: string): Promise<string[]> {
  const policies = await controlScope(env, ctx).select<{ rules: string }>("storage_policy", {}, { columns: ["rules"] });
  if (policies.length === 0) return [];
  const albums = await s.select<{ album_id: string }>("photos_album_asset", { asset_id: assetId }, { columns: ["album_id"] });
  return albums.map((a) => a.album_id).filter((id) => policies.some((p) => p.rules.includes(id)));
}

/** Photos put in an album, or taken out of it, where a policy names the album. */
export async function recheckInAlbum(env: Env, ctx: TenantContext, s: IndexScope, albumId: string, assetIds: string[], now: number): Promise<D1PreparedStatement[]> {
  if (assetIds.length === 0) return [];
  const policies = await controlScope(env, ctx).select<{ rules: string }>("storage_policy", {}, { columns: ["rules"] });
  if (!policies.some((p) => p.rules.includes(albumId))) return [];
  return recheck(env, ctx, s, await s.select<{ id: string; library_id: string }>("photos_asset", { id: { in: assetIds } }, { columns: ["id", "library_id"] }), now);
}

/** A photo that was stored with fewer copies than it should have, and why. */
export function short(s: IndexScope, asset: { id: string; library_id: string }, stored: StoreResult, now: number): D1PreparedStatement[] {
  const [held, missing] = [stored.copies.length, stored.wanted - stored.copies.length];
  if (missing <= 0 && !stored.lock && !stored.shards) return [];
  if (missing <= 0) return [s.upsertStatement("photos_repair", ["asset_id"], { asset_id: asset.id, library_id: asset.library_id, risk: 30, held, missing: stored.shards ? 1 : 0, reason: stored.shards ? "shards_wanted" : "lock_wanted", attempts: 0, not_before: 0, updated_at: now })];
  return [s.upsertStatement("photos_repair", ["asset_id"], { asset_id: asset.id, library_id: asset.library_id, risk: held === 1 ? 5 : 20, held, missing, reason: stored.reasons?.[0] ?? "copy_wanted", attempts: 0, not_before: 0, updated_at: now })];
}

export const askKeeper = (env: Env, ctx: TenantContext, requestId: string): Promise<void> => wakeKeeper(env.STORAGE_HUB_WORKER, ctx.tenantId, requestId);

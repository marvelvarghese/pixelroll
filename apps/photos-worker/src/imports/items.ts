import type { ImportItemReason, ImportItemState } from "@saas/contracts/photos-imports";
import { recheck } from "../placement.js";
import { sameFile } from "../store-asset.js";
import { assetChanges } from "../tags.js";
import { Halt, type ItemRow, type Job } from "./job.js";

// What became of a file an import found. Only one that still waits is changed:
// two runs may meet over one file, and the first to say how it ended is right.

/** A file is tried this often while its source does not answer, or it keeps changing. */
export const TRIES = 4;

export async function settle(j: Job, item: ItemRow, state: ImportItemState, reason: ImportItemReason | null, assetId: string | null = null): Promise<void> {
  await j.o.s.update("photos_import_item", { import_id: j.row.id, ref: item.ref, state: "pending" }, { state, reason, asset_id: assetId, detail: null, upload_id: null, updated_at: Date.now() });
}

/** It cannot be had now. Tried often enough it is given up, so that one bad file does not stop the rest. */
export async function notNow(j: Job, item: ItemRow, reason: ImportItemReason): Promise<void> {
  const over = item.attempts + 1 >= TRIES;
  await j.o.s.update("photos_import_item", { import_id: j.row.id, ref: item.ref, state: "pending" }, { attempts: item.attempts + 1, updated_at: Date.now(), ...(over ? { state: "failed", reason } : {}) });
}

/**
 * The library became encrypted while this file was on its way, and its photo was
 * not kept (`recordAsset`). It waits again, and nothing more is added.
 */
export async function sealed(j: Job, item: ItemRow, assetId: string): Promise<never> {
  await j.o.s.update("photos_import_item", { import_id: j.row.id, ref: item.ref, asset_id: assetId }, { state: "pending", asset_id: null, detail: item.detail, updated_at: Date.now() });
  throw new Halt({ next: "stop", problem: "encryption_required" });
}

/** Is this very file here? Then that is what became of the item. */
export async function known(j: Job, item: ItemRow, sha1: string, favourite = false): Promise<boolean> {
  const { s } = j.o;
  const same = await sameFile(s, j.row.library_id, sha1, j.row.user_id);
  if (!same) return false;
  if (same === "hidden") await settle(j, item, "skipped", "not_added");
  else if (same.asset.trashedAt) await settle(j, item, "skipped", "in_trash", same.asset.id);
  else {
    // A favourite there is one here too, if the photo is theirs to say so of.
    if (favourite && !same.asset.favourite && same.asset.ownerId === j.row.user_id) {
      const now = Date.now();
      const photo = [{ id: same.asset.id, library_id: j.row.library_id }];
      await s.atomically([s.updateStatement("photos_asset", { id: same.asset.id }, { favourite: 1, updated_at: now }), ...assetChanges(s, photo, now), ...(await recheck(j.o.env, j.o.ctx, s, photo, now))]);
    }
    await settle(j, item, "duplicate", "in_library", same.asset.id);
  }
  return true;
}

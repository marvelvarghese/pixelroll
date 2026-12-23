import type { ImportItemReason, ImportItemState } from "@saas/contracts/photos-imports";
import { Halt, type ItemRow, type Job } from "./job.js";

// What became of a file an import found. Only one that still waits is changed:
// two runs may meet over one file, and the first to say how it ended is right.

/** A file is tried this often while its source does not answer, or it keeps changing. */
export const TRIES = 4;

export async function settle(j: Job, item: ItemRow, state: ImportItemState, reason: ImportItemReason | null, assetId: string | null = null): Promise<void> {
  await j.o.s.update("photos_import_item", { import_id: j.row.id, ref: item.ref, state: "pending" }, { state, reason, asset_id: assetId, detail: null, updated_at: Date.now() });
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

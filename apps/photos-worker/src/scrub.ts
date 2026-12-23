import { newId } from "@saas/photos-db";
import type { Env } from "./env.js";
import { scrubPage, type ScrubCounts } from "./storage-client.js";

// The weekly and daily scrubs (placement design §1; PXP-6), driven from here:
// storage-hub-worker, which has the connections, looks at the copies a page at a
// time (its scrub.ts), and puts what it finds in the repair queue.

export type ScrubKind = "full" | "sample";
export interface ScrubProgress {
  runId: string;
  /** Null once every copy was looked at. */
  after: string | null;
  counts: ScrubCounts;
}

export const begin = (now = Date.now()): ScrubProgress => ({ runId: newId("scr", now), after: "", counts: { checked: 0, ok: 0, missing: 0, mismatch: 0, errors: 0 } });

/** Up to `pages` pages. Done again from the same place, it comes to the same. */
export async function scrubPages(env: Env, tenantId: string, kind: ScrubKind, from: ScrubProgress, pages: number): Promise<ScrubProgress> {
  let at = from;
  for (let i = 0; i < pages && at.after !== null; i++) {
    at = { runId: at.runId, ...(await scrubPage(env.STORAGE_HUB_WORKER!, tenantId, { runId: at.runId, kind, after: at.after, counts: at.counts }, `scrub_${at.runId}`)) };
  }
  return at;
}

import { manifest } from "./manifests.js";

// A computer at home may be off for a night or a week, and its copies are not
// lost by that (home-agent design; placement design §2). For as many days as
// its provider's manifest says they are relied on; after that a photo gets
// another copy elsewhere, and theirs count again when it is back.

const DAY = 24 * 60 * 60 * 1000;

/** Since when a connection that stopped answering at `trippedAt` has been away for too long; null when it is not, or not yet. */
export function awaySince(provider: string, trippedAt: number | null, now: number): number | null {
  const days = manifest(provider)?.capabilities.awayDays;
  if (days === undefined || trippedAt === null) return null;
  const at = trippedAt + days * DAY;
  return at <= now ? at : null;
}

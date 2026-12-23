import type { MemberSharing } from "@saas/contracts/membership";
import type { Env } from "./env.js";

// What somebody shares, and is shared with, lives with the photos. It has to
// end with their place here: otherwise a partner goes on seeing their photos,
// and a new invitation brings all of it back.

const at = (org: string, user: string, what: string) => `https://photos.internal/v1/internal/organizations/${org}/members/${user}${what}`;
const headers = (requestId: string) => ({ "x-internal-actor": "membership-worker", "x-request-id": requestId });

/**
 * Ends everything somebody shared or was shared with. False: it may not have
 * ended. Their access is over either way, with their role; photos-worker looks
 * for such people every night too. Safe to repeat.
 */
export async function endSharing(env: Env, org: string, user: string, requestId: string, tries = 3): Promise<boolean> {
  if (!env.PHOTOS_WORKER) return true;
  for (let i = 0; i < tries; i++) {
    const res = await env.PHOTOS_WORKER.fetch(at(org, user, ":ended"), { method: "POST", headers: headers(requestId) }).catch(() => null);
    await res?.body?.cancel();
    if (res?.ok) return true;
  }
  console.error(JSON.stringify({ level: "error", msg: "sharing of a former member did not end", requestId }));
  return false;
}

/** What would end; null when it cannot be said. */
export async function sharingOf(env: Env, org: string, user: string, requestId: string): Promise<MemberSharing | null> {
  if (!env.PHOTOS_WORKER) return { links: 0, partners: 0, ownAlbums: 0, libraries: [] };
  const res = await env.PHOTOS_WORKER.fetch(at(org, user, "/sharing"), { headers: headers(requestId) }).catch(() => null);
  if (!res?.ok) return null;
  return ((await res.json()) as { data: MemberSharing }).data;
}

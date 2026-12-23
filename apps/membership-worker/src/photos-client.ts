import type { MemberSharing } from "@saas/contracts/membership";
import type { Env } from "./env.js";

// What somebody shares, and is shared with, lives with the photos, and what
// their devices sign in with lives at the Immich gateway. Both have to end with
// their place here: otherwise a partner goes on seeing their photos, and a new
// invitation brings all of it back, their old phone included.

const path = (org: string, user: string, what: string) => `/v1/internal/organizations/${org}/members/${user}${what}`;
const headers = (requestId: string) => ({ "x-internal-actor": "membership-worker", "x-request-id": requestId });
const PHOTOS = "https://photos.internal";
/** Exactly this name: the gateway has a public address too, and answers this on none but its own. */
const GATEWAY = "https://immich-gateway.internal";

async function tell(worker: Fetcher | undefined, url: string, requestId: string, tries: number, go: () => Promise<boolean>): Promise<boolean> {
  if (!worker) return true;
  for (let i = 0; i < tries; i++) {
    if (!(await go())) return true;
    const res = await worker.fetch(url, { method: "POST", headers: headers(requestId) }).catch(() => null);
    await res?.body?.cancel();
    if (res?.ok) return true;
  }
  return false;
}

/**
 * Ends everything somebody shared or was shared with, and their devices'
 * sessions. False: it may not all have ended. Their access is over either way,
 * with their role; photos-worker looks for such people every night too. Safe to
 * repeat. With `while`, it is asked before each try whether they are still out.
 */
export async function endSharing(env: Env, org: string, user: string, requestId: string, opts: { while?: () => Promise<boolean> } = {}): Promise<boolean> {
  const at = path(org, user, ":ended");
  const go = opts.while ?? (async () => true);
  const [photos, devices] = await Promise.all([tell(env.PHOTOS_WORKER, PHOTOS + at, requestId, 3, go), tell(env.IMMICH_GATEWAY_WORKER, GATEWAY + at, requestId, 3, go)]);
  if (photos && devices) return true;
  console.error(JSON.stringify({ level: "error", msg: "what a former member had did not all end", photos, devices, requestId }));
  return false;
}

/** What would end; null when it cannot be said. */
export async function sharingOf(env: Env, org: string, user: string, requestId: string): Promise<MemberSharing | null> {
  if (!env.PHOTOS_WORKER) return { links: 0, partners: 0, ownAlbums: 0, libraries: [] };
  const res = await env.PHOTOS_WORKER.fetch(PHOTOS + path(org, user, "/sharing"), { headers: headers(requestId) }).catch(() => null);
  if (!res?.ok) return null;
  return ((await res.json()) as { data: MemberSharing }).data;
}

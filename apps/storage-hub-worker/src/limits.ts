import { controlScope, countConnectionsOf, type TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";

// How many connections there may be (storage-hub design §1): 50 per person, in
// all their workspaces together, and 20 per pool. A deployment raises them with
// the Worker's variables. Two requests at the same moment can pass the last
// place together; the limit guards against runaway use, so that is accepted.

function limit(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export const limitsOf = (env: Env) => ({ perUser: limit(env.MAX_CONNECTIONS_PER_USER, 50), perPool: limit(env.MAX_CONNECTIONS_PER_POOL, 20) });

/** The refusal when one more connection would be too many; null when it is not. */
export async function overLimit(env: Env, ctx: TenantContext, actorId: string, requestId: string): Promise<Response | null> {
  const { perUser, perPool } = limitsOf(env);
  // Until there are named pools, a workspace's connections are its one pool.
  const [inPool, mine] = await Promise.all([controlScope(env, ctx).count("storage_connection", { state: { not: "removed" } }), countConnectionsOf(env, actorId)]);
  if (inPool >= perPool) return errorResponse("connection_limit_reached", `A pool holds at most ${perPool} connections`, 409, requestId, { limit: perPool, per: "pool" });
  if (mine >= perUser) return errorResponse("connection_limit_reached", `One person can have at most ${perUser} connections`, 409, requestId, { limit: perUser, per: "user" });
  return null;
}

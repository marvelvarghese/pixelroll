import { resolveTenant } from "@saas/photos-db";
import { shardBytes } from "@saas/storage-adapters";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { groupsFor, liveConnections, MATCH_KINDS, parsePolicy, place, planShards, poolsOf, STRATEGIES, type PlacementConnection, type PlacementPlan, type Pool } from "./placement.js";

// POST /v1/organizations/{org}/storage/placement:dry-run
// {assets: [{id, sizeBytes, kind?, mime?, favourite?, takenAt?}], connections?: PlacementConnection[],
//  pools?: [{id, strategy?, members}], rules?: PolicyRule[]}
// Where would these assets go? With `connections` (and `pools`), a what-if over
// a proposed set; without, over the tenant's live ones. With `rules`, by them,
// otherwise by role. Nothing is reserved.

const MAX_ASSETS = 200;

/** Where one new photo's copies would go, and its shards, if it is to be cut. */
export function planOf(id: string, sizeBytes: number, conns: PlacementConnection[], by: ReturnType<typeof groupsFor>, pools: ReadonlyMap<string, Pool>): PlacementPlan & { shards?: (string | null)[] } {
  const { erasure } = by;
  const none: PlacementPlan = { targets: [], wanted: 0, spilled: 0, underReplicated: false };
  const whole = erasure && by.groups.length === 0 ? none : place(id, sizeBytes, conns, by.groups, by.spread);
  if (!erasure) return whole;
  const { missing } = planShards(id, shardBytes({ k: erasure.k, sizeBytes }), erasure.k + erasure.m, [], conns, pools.get(erasure.pool) ?? { members: [] }, by.spread);
  const reasons = [...(whole.reasons ?? []), ...missing.flatMap((m) => m.reason ?? [])];
  return { ...whole, shards: missing.map((m) => m.target), underReplicated: whole.underReplicated || missing.some((m) => !m.target), ...(reasons.length ? { reasons } : {}) };
}

function validConnections(v: unknown): PlacementConnection[] | null {
  if (!Array.isArray(v) || v.length > 50) return null;
  const roles = ["primary", "backup", "spare"];
  return v.every((c) => c && typeof c.id === "string" && roles.includes(c.role))
    ? v.map((c) => ({
        id: String(c.id),
        role: c.role,
        state: c.state ?? "active",
        mode: c.mode ?? "rw",
        breaker: c.breaker ?? "closed",
        priority: Number(c.priority ?? 5),
        capBytes: c.capBytes ?? null,
        usedBytes: Number(c.usedBytes ?? 0),
        failureDomain: c.failureDomain ?? {},
      }))
    : null;
}

function validPools(v: unknown): Map<string, Pool> | null {
  if (!Array.isArray(v) || v.length > 50) return null;
  const ok = v.every((p) => p && typeof p.id === "string" && Array.isArray(p.members) && p.members.length <= 50 && p.members.every((m: unknown) => typeof m === "string") && (p.strategy === undefined || STRATEGIES.includes(p.strategy)));
  return ok ? new Map(v.map((p) => [p.id, { id: p.id, strategy: p.strategy ?? "rendezvous", members: p.members }])) : null;
}

export async function handleDryRun(env: Env, org: string, actorId: string, body: unknown, requestId: string): Promise<Response> {
  const b = (body ?? {}) as { assets?: unknown; connections?: unknown; pools?: unknown; rules?: unknown };
  if (!Array.isArray(b.assets) || b.assets.length === 0 || b.assets.length > MAX_ASSETS) {
    return errorResponse("validation_failed", `assets: 1..${MAX_ASSETS} of {id, sizeBytes}`, 400, requestId);
  }
  const assets = b.assets as { id?: unknown; sizeBytes?: unknown; kind?: unknown; mime?: unknown; favourite?: unknown; takenAt?: unknown }[];
  if (!assets.every((a) => typeof a.id === "string" && Number.isInteger(a.sizeBytes) && (a.sizeBytes as number) >= 0)) {
    return errorResponse("validation_failed", "each asset needs a string id and an integer sizeBytes", 400, requestId);
  }

  if (!assets.every((a) => (a.kind === undefined || MATCH_KINDS.includes(a.kind as never)) && (a.mime === undefined || typeof a.mime === "string"))) {
    return errorResponse("validation_failed", `kind is one of ${MATCH_KINDS.join(", ")}; mime is a string`, 400, requestId);
  }

  let conns: PlacementConnection[];
  let pools: Map<string, Pool>;
  let source: "proposed" | "live";
  if (b.connections !== undefined) {
    const v = validConnections(b.connections);
    const p = validPools(b.pools ?? []);
    if (!v || !p) return errorResponse("validation_failed", "connections: up to 50 of {id, role, …}; pools: up to 50 of {id, members, strategy?}", 400, requestId);
    [conns, pools] = [v, p];
    source = "proposed";
  } else {
    const ctx = await resolveTenant(env, org, actorId);
    if (!ctx) return errorResponse("tenant_not_found", "This workspace has no photos library yet", 404, requestId);
    [conns, pools] = await Promise.all([liveConnections(env, ctx), poolsOf(env, ctx)]);
    source = "live";
  }
  const read = b.rules === undefined ? null : parsePolicy({ rules: b.rules }, pools);
  if (read && "problems" in read) return errorResponse("policy_invalid", "The rules need fixing", 400, requestId, { problems: read.problems });

  const now = Date.now();
  const plans = assets.map((a) => {
    const [id, sizeBytes] = [a.id as string, a.sizeBytes as number];
    const taken = typeof a.takenAt === "string" ? Date.parse(a.takenAt) : NaN;
    const facts = { kind: (a.kind ?? "image") as (typeof MATCH_KINDS)[number], mime: (a.mime as string | undefined) ?? "image/jpeg", sizeBytes, takenAt: Number.isFinite(taken) ? taken : now, ownerId: actorId, favourite: a.favourite === true, albumIds: [] };
    const by = groupsFor(read?.policy ?? null, facts, pools, conns, now);
    return { assetId: id, rule: by.rule, ...planOf(id, sizeBytes, conns, by, pools) };
  });
  return successResponse(
    {
      source,
      connections: conns.length,
      underReplicated: plans.filter((p) => p.underReplicated).length,
      spilled: plans.reduce((n, p) => n + p.spilled, 0),
      plans,
    },
    requestId,
  );
}

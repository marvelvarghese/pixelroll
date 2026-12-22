import { controlScope, resolveTenant } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { place, type PlacementConnection } from "./placement.js";

// POST /v1/organizations/{org}/storage/placement:dry-run
// {assets: [{id, sizeBytes}], connections?: PlacementConnection[]}
// Where would these assets go? With `connections`, a what-if over a proposed
// set; without, over the tenant's live connections. Nothing is reserved.

const MAX_ASSETS = 200;

interface ConnRow {
  id: string;
  role: PlacementConnection["role"];
  state: PlacementConnection["state"];
  mode: PlacementConnection["mode"];
  breaker: PlacementConnection["breaker"];
  priority: number;
  cap_bytes: number | null;
  quota_used: number | null;
  failure_domain: string;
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

export async function handleDryRun(env: Env, org: string, actorId: string, body: unknown, requestId: string): Promise<Response> {
  const b = (body ?? {}) as { assets?: unknown; connections?: unknown };
  if (!Array.isArray(b.assets) || b.assets.length === 0 || b.assets.length > MAX_ASSETS) {
    return errorResponse("validation_failed", `assets: 1..${MAX_ASSETS} of {id, sizeBytes}`, 400, requestId);
  }
  const assets = b.assets as { id?: unknown; sizeBytes?: unknown }[];
  if (!assets.every((a) => typeof a.id === "string" && Number.isInteger(a.sizeBytes) && (a.sizeBytes as number) >= 0)) {
    return errorResponse("validation_failed", "each asset needs a string id and an integer sizeBytes", 400, requestId);
  }

  let conns: PlacementConnection[];
  let source: "proposed" | "live";
  if (b.connections !== undefined) {
    const v = validConnections(b.connections);
    if (!v) return errorResponse("validation_failed", "connections: up to 50 of {id, role, …}", 400, requestId);
    conns = v;
    source = "proposed";
  } else {
    const ctx = await resolveTenant(env, org, actorId);
    if (!ctx) return errorResponse("tenant_not_found", "This workspace has no photos library yet", 404, requestId);
    const rows = await controlScope(env, ctx).select<ConnRow>("storage_connection", { state: { not: "removed" } });
    conns = rows.map((r) => ({
      id: r.id,
      role: r.role,
      state: r.state,
      mode: r.mode,
      breaker: r.breaker,
      priority: r.priority,
      capBytes: r.cap_bytes,
      usedBytes: r.quota_used ?? 0,
      failureDomain: JSON.parse(r.failure_domain || "{}") as PlacementConnection["failureDomain"],
    }));
    source = "live";
  }

  const plans = assets.map((a) => ({ assetId: a.id as string, ...place(a.id as string, a.sizeBytes as number, conns) }));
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

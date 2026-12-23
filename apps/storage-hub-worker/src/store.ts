import { contextForTenant, type TenantContext } from "@saas/photos-db";
import { hashOf, provesContent } from "@saas/storage-adapters";
import type { Env } from "./env.js";
import { readFacts } from "./facts.js";
import { errorResponse, successResponse } from "./http.js";
import { connectionAdapter, priorityOf } from "./objects.js";
import { evaluate, groupsFor, layoutOf, roleGroups, wantedOf, type Missing } from "./placement.js";
import { isFull, withRoom } from "./space.js";

// Storing an asset's original copies (design §1.3, PX-16): placement by its
// library's policy, or by role; its bytes reserved on each connection first; the
// copies written side by side; and what did not land sent somewhere else that
// may hold it. Internal: photos-worker calls it during an upload.
//
//   POST /v1/internal/tenants/{ten}/assets/{ast}:store?key=…&facts=…   body: bytes
//        facts: {libraryId, kind, mime, ownerId, takenAt, favourite}, for the policy's rules

export const STORE_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/assets\/(ast_[0-9A-HJKMNP-TV-Z]{26}):store$/;
/** A copy that nowhere takes is left to the repair queue rather than keep a person waiting. */
const ROUNDS = 4;
const KEY_RE = /^[A-Za-z0-9._\-/]{1,512}$/;

export interface StoredCopy {
  connectionId: string;
  path: string;
  providerChecksum: string | null;
  checksumKind: string;
  sizeBytes: number;
}

export async function handleStore(request: Request, env: Env, tenantId: string, assetId: string, requestId: string): Promise<Response> {
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  if (!ctx) return errorResponse("tenant_not_found", "No such tenant", 404, requestId);
  const q = new URL(request.url).searchParams;
  const key = q.get("key") ?? "";
  if (!KEY_RE.test(key) || key.includes("..")) return errorResponse("validation_failed", "Invalid key", 400, requestId);
  const body = new Uint8Array(await request.arrayBuffer());
  const contentType = request.headers.get("content-type") ?? "application/octet-stream";

  const layout = await layoutOf(env, ctx);
  if (layout.conns.length === 0) return errorResponse("no_connections", "Add a storage connection before uploading", 409, requestId);
  const about = readFacts(q.get("facts"), body.byteLength);
  const by = about ? groupsFor(layout.policyOf(about.libraryId), about.facts, layout.pools, layout.conns, Date.now()) : { groups: roleGroups(layout.conns), spread: "provider" as const, lock: undefined, erasure: undefined };
  // It is cut into shards afterwards (shards.ts). Until then it is as safe as any
  // other photo: two whole copies, on connections that will have shards of it.
  const groups = by.erasure && by.groups.length === 0 ? [{ from: layout.pools.get(by.erasure.pool)?.members ?? [], count: 2, pool: by.erasure.pool }] : by.groups;

  // What is known of the connections changes as they answer: one that is full or
  // does not take the file is passed over, and its copy goes to the next, or to
  // a spare.
  let conns = layout.conns;
  const copies: StoredCopy[] = [];
  const failed = new Map<string, string>();
  let plan: Missing[] = [];
  let spilled = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const held = copies.map((c) => ({ id: c.connectionId, connectionId: c.connectionId, state: "ok" as const }));
    plan = evaluate(assetId, body.byteLength, held, conns, groups, by.spread).missing;
    const targets = plan.flatMap((m) => (m.target ? [{ id: m.target, spilled: m.spilled }] : []));
    if (targets.length === 0) break;
    await Promise.all(
      targets.map(async (t) => {
        try {
          copies.push(await write(env, ctx, t.id, key, body, contentType, priorityOf(request), requestId));
          if (t.spilled) spilled++;
        } catch (err) {
          failed.set(t.id, isFull(err) ? "quota_exceeded" : err instanceof Error ? err.message : String(err));
          conns = conns.map((c) => (c.id !== t.id ? c : isFull(err) ? { ...c, capBytes: 0 } : { ...c, breaker: "open" as const }));
        }
      }),
    );
  }
  const reasons = plan.flatMap((m) => (m.reason ? [m.reason] : []));
  if (copies.length === 0 && failed.size === 0) return errorResponse("under_replicated", "No connection can take this file", 409, requestId, { reasons });
  // Full everywhere is not a failure of ours or the provider's: it says what to do.
  if (copies.length === 0 && [...failed.values()].every((e) => e === "quota_exceeded")) return errorResponse("quota_exceeded", "No connection has room for this file", 409, requestId);
  return successResponse({ wanted: wantedOf(groups), copies, ...(by.lock ? { lock: true } : {}), ...(by.erasure ? { shards: true } : {}), failed: [...failed].map(([connectionId, error]) => ({ connectionId, error })), spilled, ...(reasons.length ? { reasons } : {}) }, requestId, copies.length ? 201 : 502);
}

/** One copy, with its bytes reserved first and its content checked against what the provider says it got. */
async function write(env: Env, ctx: TenantContext, connectionId: string, key: string, body: Uint8Array, contentType: string, priority: number, requestId: string): Promise<StoredCopy> {
  const { adapter } = await connectionAdapter(env, ctx, connectionId, requestId, { priority });
  const stored = await withRoom(env, ctx, connectionId, body.byteLength, async () => {
    const s = await adapter.put(key, body, contentType);
    if (provesContent(s, { providerHash: hashOf(s.checksumKind, body) }) === false) {
      await adapter.delete(s.path).catch(() => undefined);
      throw new Error(`${adapter.provider}: what it holds is not what was sent`);
    }
    return s;
  });
  return { connectionId, path: stored.path, providerChecksum: stored.providerChecksum, checksumKind: stored.checksumKind, sizeBytes: stored.sizeBytes };
}

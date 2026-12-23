import type { PlannedAsset, PolicyDryRun, StoragePolicy } from "@saas/contracts/placement";
import { controlScope, indexScope, newId, viewerOf, type TenantContext } from "@saas/photos-db";
import { audit } from "./alerts.js";
import { tenant, type Actor } from "./connections.js";
import type { Env } from "./env.js";
import { ASSET_COLUMNS, factsOf, type AssetRow } from "./facts.js";
import { planOf } from "./dry-run.js";
import { errorResponse, successResponse } from "./http.js";
import { CANNOT_LOCK, canLock } from "./lock.js";
import { wakeKeeper } from "./keeper.js";
import { groupsFor, layoutOf, parsePolicy, warnings, type Layout, type PolicyRules } from "./placement.js";

// Policies (placement design §2, grand design §1.4): where a library's photos
// go, as ordered rules. Any member may read them, because the owner of a library
// chooses one for it (photos-worker, PATCH …/photos/libraries/{lib}); only an
// owner or admin of the workspace changes them.
//
//   GET|POST            …/storage/policies
//   GET|PATCH|DELETE    …/storage/policies/{plc}
//   POST                …/storage/policies/{plc}:dry-run   {rules?, libraryId?, sample?}
//   POST                …/storage/policies:dry-run         {rules, libraryId?, sample?}, before there is one
//
// A change is written over the old rules, with a higher version. Photos already
// stored are looked at again: copies a rule now asks for are made; copies it no
// longer asks for stay until a rebalance.
//
// Rules that lock with `compliance` need `acceptCompliance: true` each time they
// come to count for more photos: when they are written, when their policy becomes
// the default, when a library is given it (photos-worker), and when the pool they
// lock in changes (pools.ts).

export const POLICIES_RE = /^\/v1\/organizations\/([^/]+)\/storage\/policies$/;
export const POLICY_RE = /^\/v1\/organizations\/([^/]+)\/storage\/policies\/(plc_[0-9A-HJKMNP-TV-Z]{26})$/;
export const POLICY_DRY_RUN_RE = /^\/v1\/organizations\/([^/]+)\/storage\/policies\/(plc_[0-9A-HJKMNP-TV-Z]{26}):dry-run$/;
export const NEW_POLICY_DRY_RUN_RE = /^\/v1\/organizations\/([^/]+)\/storage\/policies:dry-run$/;
const MAX_POLICIES = 50;
const SAMPLE = 100;

interface PolicyRow {
  id: string;
  name: string;
  version: number;
  rules: string;
  created_at: number;
}

/** Rules that lock where nothing can lock any more: a bucket was removed, or is being emptied. */
const unlocked = (policy: PolicyRules, l: Layout) =>
  policy.rules.flatMap((r, i) => {
    const there = (l.pools.get(r.lock?.pool ?? "")?.members ?? []).filter((id) => ["active", "paused"].includes(l.conns.find((c) => c.id === id)?.state ?? ""));
    return r.lock && there.every((id) => l.lockable.get(id) === false) ? [{ at: `rules[${i}].lock`, problem: "the pool has no bucket with Object Lock any more, so photos are not locked" }] : [];
  });

const wire = (r: PolicyRow, l: Layout): StoragePolicy => {
  const policy = JSON.parse(r.rules) as PolicyRules;
  return { id: r.id, name: r.name, version: r.version, rules: policy.rules, isDefault: l.defaultPolicyId === r.id, warnings: [...warnings(policy, l.pools, l.conns), ...unlocked(policy, l)], createdAt: new Date(r.created_at).toISOString() };
};
const bodyOf = async (request: Request): Promise<Record<string, unknown>> => {
  const b: unknown = await request.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
};
const nameOf = (v: unknown): string | null => (typeof v === "string" && v.trim() && v.trim().length <= 80 ? v.trim() : null);
const invalidRules = (problems: { at: string; problem: string }[], requestId: string) =>
  errorResponse("policy_invalid", problems.length === 1 ? `${problems[0]!.at}: ${problems[0]!.problem}` : `${problems.length} things in the rules need fixing`, 400, requestId, { problems });

/**
 * What stands against locking as these rules say, or null. Object Lock is set
 * when a bucket is made, so each bucket is asked; and a lock that nobody can take
 * off again is only accepted from somebody who said they know that.
 */
async function lockRefused(env: Env, ctx: TenantContext, policy: PolicyRules, layout: Layout, accepted: unknown, requestId: string): Promise<Response | null> {
  const locks = policy.rules.flatMap((r, i) => (r.lock ? [{ at: `rules[${i}].lock`, ...r.lock }] : []));
  const problems: { at: string; problem: string }[] = [];
  for (const l of locks) {
    const can = await canLock(env, ctx, layout, layout.pools.get(l.pool)?.members ?? [], requestId);
    if (can !== "yes") problems.push({ at: `${l.at}.pool`, problem: CANNOT_LOCK[can] });
  }
  if (problems.length) return invalidRules(problems, requestId);
  if (locks.some((l) => l.mode === "compliance") && accepted !== true) {
    return errorResponse("confirmation_required", "A compliance lock cannot be taken off by anybody before its days are over, and the storage has to be paid for until then. Send acceptCompliance: true if that is what you want", 409, requestId);
  }
  return null;
}

/** The policy that was the default is so no more, and whoever has it open is to notice. */
async function noLongerDefault(scope: ReturnType<typeof controlScope>, id: string | null): Promise<void> {
  const was = id === null ? null : await scope.first<{ version: number }>("storage_policy", { id }, { columns: ["version"] });
  // Changed at this very moment by somebody else: then its version went up already.
  if (was) await scope.update("storage_policy", { id: id!, version: was.version }, { version: was.version + 1 });
}

export async function handlePolicies(request: Request, env: Env, org: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(env, ctx);
  const layout = await layoutOf(env, ctx);
  if (request.method === "GET") {
    const rows = await scope.select<PolicyRow>("storage_policy", {}, { orderBy: [["created_at", "asc"]] });
    return successResponse(rows.map((r) => wire(r, layout)), requestId);
  }
  const b = await bodyOf(request);
  const name = nameOf(b.name);
  if (!name) return errorResponse("validation_failed", "name: 1 to 80 characters", 400, requestId);
  if (b.isDefault !== undefined && typeof b.isDefault !== "boolean") return errorResponse("validation_failed", "isDefault: true or false", 400, requestId);
  const read = parsePolicy({ rules: b.rules }, layout.pools);
  if ("problems" in read) return invalidRules(read.problems, requestId);
  const refused = await lockRefused(env, ctx, read.policy, layout, b.acceptCompliance, requestId);
  if (refused) return refused;
  if (layout.policies.size >= MAX_POLICIES) return errorResponse("quota_exceeded", `A workspace has up to ${MAX_POLICIES} policies`, 409, requestId);
  const now = Date.now();
  const id = newId("plc", now);
  await scope.atomically([
    scope.insertStatement("storage_policy", { id, name, rules: JSON.stringify(read.policy), created_at: now }),
    ...(b.isDefault ? [scope.upsertStatement("storage_setting", ["tenant_id"], { default_policy_id: id, updated_at: now })] : []),
  ]);
  if (b.isDefault) await noLongerDefault(scope, layout.defaultPolicyId);
  await audit(env, ctx, "storage.policy.updated", { kind: "storage_policy", id, label: name }, `Storage policy "${name}" added`, { actor, requestId, payload: { version: 1, isDefault: b.isDefault === true } });
  if (b.isDefault) await wakeKeeper(env, ctx.tenantId, { survey: "policy_changed" });
  return successResponse(wire((await scope.first<PolicyRow>("storage_policy", { id }))!, await layoutOf(env, ctx)), requestId, 201);
}

export async function handlePolicy(request: Request, env: Env, org: string, id: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(env, ctx);
  const row = await scope.first<PolicyRow>("storage_policy", { id });
  if (!row) return errorResponse("not_found", "No such policy", 404, requestId);
  const layout = await layoutOf(env, ctx);
  if (request.method === "GET") return successResponse(wire(row, layout), requestId);
  const subject = { kind: "storage_policy", id, label: row.name };
  const inUse = async () => layout.defaultPolicyId === id || (await scope.count("photos_library", { policy_id: id })) > 0;
  if (request.method === "DELETE") {
    if (await inUse()) return errorResponse("policy_in_use", `"${row.name}" is the default, or a library follows it; choose another for them first`, 409, requestId);
    await scope.delete("storage_policy", { id });
    await audit(env, ctx, "storage.policy.updated", subject, `Storage policy "${row.name}" removed`, { actor, requestId, payload: { removed: true } });
    return successResponse({ id, deleted: true }, requestId);
  }

  const b = await bodyOf(request);
  const patch: Record<string, string | number> = {};
  if (b.name !== undefined) {
    const name = nameOf(b.name);
    if (!name) return errorResponse("validation_failed", "name: 1 to 80 characters", 400, requestId);
    patch.name = name;
  }
  if (b.isDefault !== undefined && typeof b.isDefault !== "boolean") return errorResponse("validation_failed", "isDefault: true or false", 400, requestId);
  const wasDefault = layout.defaultPolicyId === id;
  const defaults = b.isDefault === true && !wasDefault ? id : b.isDefault === false && wasDefault ? null : undefined;
  let rules: PolicyRules | null = null;
  if (b.rules !== undefined) {
    const read = parsePolicy({ rules: b.rules }, layout.pools);
    if ("problems" in read) return invalidRules(read.problems, requestId);
    rules = read.policy;
    patch.rules = JSON.stringify(rules);
  } else if (defaults === id) rules = JSON.parse(row.rules) as PolicyRules; // They come to count for every library that names no policy.
  const refused = rules && (await lockRefused(env, ctx, rules, layout, b.acceptCompliance, requestId));
  if (refused) return refused;
  const stale = () => errorResponse("conflict", "This policy was changed meanwhile; look at it again", 409, requestId, { version: row.version });
  if (b.version !== undefined && b.version !== row.version) return stale();
  const now = Date.now();
  // Being the default is part of what was read, so it raises the version too.
  if ((Object.keys(patch).length || defaults !== undefined) && (await scope.update("storage_policy", { id, version: row.version }, { ...patch, version: row.version + 1 })) === 0) return stale();
  if (defaults !== undefined) await scope.atomically([scope.upsertStatement("storage_setting", ["tenant_id"], { default_policy_id: defaults, updated_at: now })]);
  if (defaults === id) await noLongerDefault(scope, layout.defaultPolicyId);
  if (Object.keys(patch).length || defaults !== undefined) {
    await audit(env, ctx, "storage.policy.updated", subject, `Storage policy "${row.name}" changed`, { actor, requestId, payload: { changed: Object.keys(patch), ...(defaults === undefined ? {} : { isDefault: defaults !== null }) } });
    if (defaults !== undefined || (patch.rules && (await inUse()))) await wakeKeeper(env, ctx.tenantId, { survey: "policy_changed" });
  }
  return successResponse(wire((await scope.first<PolicyRow>("storage_policy", { id }))!, await layoutOf(env, ctx)), requestId);
}

/**
 * Where the newest photos would go if they were added now, by a policy as it is
 * or with other rules. It names photos, so it looks only at libraries the person
 * asking is a member of: running the workspace's storage does not open them.
 */
export async function handlePolicyDryRun(request: Request, env: Env, org: string, id: string | null, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const layout = await layoutOf(env, ctx);
  const saved = id === null ? null : layout.policies.get(id);
  if (saved === undefined) return errorResponse("not_found", "No such policy", 404, requestId);
  const b = await bodyOf(request);
  let policy = saved;
  if (b.rules !== undefined || !policy) {
    const read = parsePolicy({ rules: b.rules }, layout.pools);
    if ("problems" in read) return invalidRules(read.problems, requestId);
    policy = read.policy;
  }
  const sample = b.sample ?? SAMPLE;
  if (!Number.isInteger(sample) || (sample as number) < 1 || (sample as number) > SAMPLE) return errorResponse("validation_failed", `sample: 1 to ${SAMPLE}`, 400, requestId);
  const mine = [...(await viewerOf(env, ctx)).libraries.keys()];
  if (b.libraryId !== undefined && !mine.includes(b.libraryId as string)) return errorResponse("not_found", "No such library", 404, requestId);
  return successResponse(await dryRun(env, ctx, layout, policy, b.libraryId === undefined ? mine : [b.libraryId as string], sample as number), requestId);
}

async function dryRun(env: Env, ctx: TenantContext, layout: Layout, policy: PolicyRules, libraryIds: string[], sample: number): Promise<PolicyDryRun> {
  const s = indexScope(env, ctx);
  // Someone's locked photo is theirs alone, even as a name in a list.
  const rows = await s.select<AssetRow>("photos_asset", { library_id: { in: libraryIds }, trashed_at: null, visibility: { not: "locked" } }, { columns: ASSET_COLUMNS, orderBy: [["taken_at", "desc"]], limit: sample });
  const inAlbums = rows.length ? await s.select<{ asset_id: string; album_id: string }>("photos_album_asset", { asset_id: { in: rows.map((r) => r.id) } }, { columns: ["asset_id", "album_id"] }) : [];
  const now = Date.now();
  // As if nothing were stored yet, but as full as things are.
  const assets = rows.map((r): PlannedAsset => {
    const by = groupsFor(policy, factsOf(r, inAlbums.filter((a) => a.asset_id === r.id).map((a) => a.album_id)), layout.pools, layout.conns, now);
    return { assetId: r.id, rule: by.rule, ...planOf(r.id, r.size_bytes, layout.conns, by, layout.pools) };
  });
  const byConnection: Record<string, number> = {};
  for (const t of assets.flatMap((a) => [...a.targets, ...(a.shards ?? []).filter((x) => x !== null)])) byConnection[t] = (byConnection[t] ?? 0) + 1;
  return { assets, byConnection, underReplicated: assets.filter((a) => a.underReplicated).length, spilled: assets.reduce((n, a) => n + a.spilled, 0), warnings: warnings(policy, layout.pools, layout.conns) };
}

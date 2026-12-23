import { CONTROL_TABLES, INDEX_TABLES, TenancyError, type ControlTable, type IndexTable } from "./schema.js";
import { makeContext, TenantScope, type TenantContext } from "./scope.js";

// Tenant lookup and creation, and the tenant→shard router (design §1.5).
// These read photos_tenant by org (and project), the one lookup that is not
// tenant-scoped: it is how a tenant scope is made. The caller must already
// have checked that the actor belongs to the org (photos-worker asks
// membership before calling).

export const SHARD_COUNT = 4;

export interface ShardEnv {
  DB_CONTROL?: D1Database;
  DB_IDX_00?: D1Database;
  DB_IDX_01?: D1Database;
  DB_IDX_02?: D1Database;
  DB_IDX_03?: D1Database;
  /**
   * Not a binding: a request may be about these libraries only (a virtual
   * Immich server shows some of a workspace's). Everything in this package that
   * names photos then leaves out the rest, even a person's own. It can only
   * narrow what someone sees. Set for one request by photos-worker's router.
   */
  LIBRARY_SCOPE?: readonly string[];
}

/** The databases among them. */
export type ShardBinding = Exclude<keyof ShardEnv, "LIBRARY_SCOPE">;

export interface TenantRow {
  id: string;
  org_id: string;
  project_id: string;
  shard_id: number;
  created_at: number;
}

export function controlDb(env: ShardEnv): D1Database {
  if (!env.DB_CONTROL) throw new TenancyError("DB_CONTROL is not bound");
  return env.DB_CONTROL;
}

/** The index shard a tenant lives in. */
export function indexDb(env: ShardEnv, shardId: number): D1Database {
  if (!Number.isInteger(shardId) || shardId < 0 || shardId >= SHARD_COUNT) throw new TenancyError(`no index shard ${shardId}`);
  const db = env[`DB_IDX_0${shardId}` as ShardBinding];
  if (!db) throw new TenancyError(`DB_IDX_0${shardId} is not bound`);
  return db;
}

/** The tenant of an org's project (or its only tenant), as a context for this actor. */
export async function resolveTenant(env: ShardEnv, orgId: string, actorId: string, projectId?: string): Promise<TenantContext | null> {
  const db = controlDb(env);
  const row = projectId
    ? await db.prepare("SELECT * FROM photos_tenant WHERE org_id = ? AND project_id = ?").bind(orgId, projectId).first<TenantRow>()
    : await db.prepare("SELECT * FROM photos_tenant WHERE org_id = ? ORDER BY created_at LIMIT 1").bind(orgId).first<TenantRow>();
  if (!row) return null;
  return makeContext({ tenantId: row.id, shardId: row.shard_id, orgId: row.org_id, actorId });
}

/**
 * Picks the shard for a new tenant: the one with the fewest tenants. PX-B's
 * fill threshold (8 GB) is enforced by marking a shard full in config later;
 * until a shard nears it, spreading by count is enough.
 */
export async function pickShard(env: ShardEnv): Promise<number> {
  const rows = await controlDb(env).prepare("SELECT shard_id, count(*) AS n FROM photos_tenant GROUP BY shard_id").all<{ shard_id: number; n: number }>();
  const counts = Array.from({ length: SHARD_COUNT }, (_, i) => rows.results.find((r) => r.shard_id === i)?.n ?? 0);
  return counts.indexOf(Math.min(...counts));
}

export async function createTenant(
  env: ShardEnv,
  v: { id: string; orgId: string; projectId: string; actorId: string; now: number },
): Promise<TenantContext> {
  if (!/^ten_[0-9A-HJKMNP-TV-Z]{26}$/.test(v.id)) throw new TenancyError("tenant id must be ten_<ULID>");
  const shardId = await pickShard(env);
  await controlDb(env)
    .prepare("INSERT INTO photos_tenant (id, org_id, project_id, shard_id, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(v.id, v.orgId, v.projectId, shardId, v.now)
    .run();
  return makeContext({ tenantId: v.id, shardId, orgId: v.orgId, actorId: v.actorId });
}

export function controlScope(env: ShardEnv, ctx: TenantContext): TenantScope<ControlTable> {
  return new TenantScope(controlDb(env), ctx, Object.keys(CONTROL_TABLES) as ControlTable[]);
}

export function indexScope(env: ShardEnv, ctx: TenantContext): TenantScope<IndexTable> {
  return new TenantScope(indexDb(env, ctx.shardId), ctx, Object.keys(INDEX_TABLES) as IndexTable[]);
}

/** One round trip to a shard, for health checks; returns its latency in ms. */
export async function pingDb(db: D1Database): Promise<number> {
  const started = Date.now();
  const row = await db.prepare("SELECT 1 AS one").first<{ one: number }>();
  if (row?.one !== 1) throw new TenancyError("ping returned no row");
  return Date.now() - started;
}

/**
 * The context for a tenant by id, for internal callers that already resolved
 * it (photos-worker calling storage-hub over a service binding, a Workflow
 * step). Never built from a public request.
 */
export async function contextForTenant(env: ShardEnv, tenantId: string, actorId: string): Promise<TenantContext | null> {
  const row = await controlDb(env).prepare("SELECT * FROM photos_tenant WHERE id = ?").bind(tenantId).first<TenantRow>();
  return row ? makeContext({ tenantId: row.id, shardId: row.shard_id, orgId: row.org_id, actorId }) : null;
}

/** Every tenant's id, for scheduled work (scrub). */
export async function listTenantIds(env: ShardEnv): Promise<string[]> {
  const rows = await controlDb(env).prepare("SELECT id FROM photos_tenant ORDER BY id").all<{ id: string }>();
  return rows.results.map((r) => r.id);
}

/**
 * Large uploads, in every tenant, that nothing has moved since `before`: a
 * client that left does not finish them. Ids and tenants only; each is then
 * opened in its own tenant's scope.
 */
export async function idleUploads(env: ShardEnv, state: "open" | "checking", before: number, limit: number): Promise<{ id: string; tenantId: string }[]> {
  const rows = await controlDb(env).prepare("SELECT id, tenant_id FROM photos_upload WHERE state = ? AND updated_at < ? ORDER BY updated_at LIMIT ?").bind(state, before, limit).all<{ id: string; tenant_id: string }>();
  return rows.results.map((r) => ({ id: r.id, tenantId: r.tenant_id }));
}

/** Camera folders, in every tenant, that were not looked through since `before`. Ids and tenants only, as above. */
export async function dueCameraFolders(env: ShardEnv, before: number, limit: number): Promise<{ id: string; tenantId: string }[]> {
  const rows = await controlDb(env).prepare("SELECT id, tenant_id FROM photos_camera_folder WHERE state = 'on' AND checked_at < ? ORDER BY checked_at LIMIT ?").bind(before, limit).all<{ id: string; tenant_id: string }>();
  return rows.results.map((r) => ({ id: r.id, tenantId: r.tenant_id }));
}

/**
 * How many storage connections a person has, in every workspace, for the limit
 * per person. A number about the caller alone: nothing of a tenant is read out.
 */
export async function countConnectionsOf(env: ShardEnv, actorId: string): Promise<number> {
  const row = await controlDb(env)
    .prepare("SELECT count(*) AS n FROM storage_connection_health h JOIN storage_connection c ON c.id = h.connection_id WHERE h.created_by = ? AND c.state <> 'removed'")
    .bind(actorId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export interface HomeAgentIdentity {
  id: string;
  tenantId: string;
  tokenHash: string;
}

/**
 * Who an agent is, by the id in its token: whose it is and the hash the whole
 * token must have. Only for checking that token, before anything is known
 * about the caller. A revoked agent is not there.
 */
export async function homeAgentIdentity(env: ShardEnv, agentId: string): Promise<HomeAgentIdentity | null> {
  const r = await controlDb(env).prepare("SELECT id, tenant_id, token_hash FROM home_agent WHERE id = ? AND state = 'active'").bind(agentId).first<{ id: string; tenant_id: string; token_hash: string }>();
  return r && { id: r.id, tenantId: r.tenant_id, tokenHash: r.token_hash };
}

/** Uses up a pairing code, by its hash: whoever deletes the row has it, so it works once. Null for one that is unknown, used or too old. */
export async function takeAgentCode(env: ShardEnv, codeHash: string, now: number): Promise<{ tenantId: string; name: string; createdBy: string } | null> {
  const r = await controlDb(env).prepare("DELETE FROM home_agent_code WHERE code_hash = ? RETURNING tenant_id, name, created_by, expires_at").bind(codeHash).first<{ tenant_id: string; name: string; created_by: string; expires_at: number }>();
  return r && r.expires_at > now ? { tenantId: r.tenant_id, name: r.name, createdBy: r.created_by } : null;
}

export interface ImmichServerRow {
  id: string;
  tenant_id: string;
  name: string;
  slug: string;
  hostname: string;
  custom_hostname: string | null;
  state: "active" | "paused" | "deleted";
  app_major_pinned: string;
  oauth_enabled: number;
  created_by: string;
  created_at: number;
  updated_at: number;
}

/**
 * A virtual Immich server by its slug, across tenants, with a context for its
 * tenant. This is how the gateway learns which tenant a request on
 * `/s/<slug>/api/…` (or `<slug>.<domain>`) belongs to; deleted servers are not found.
 */
export async function immichServerBySlug(env: ShardEnv, slug: string, actorId: string): Promise<{ server: ImmichServerRow; ctx: TenantContext } | null> {
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(slug)) return null;
  const server = await controlDb(env).prepare("SELECT * FROM immich_server WHERE slug = ? AND state <> 'deleted'").bind(slug).first<ImmichServerRow>();
  if (!server) return null;
  const ctx = await contextForTenant(env, server.tenant_id, actorId);
  return ctx ? { server, ctx } : null;
}

/** A virtual Immich server by the hostname its owner gave it, once Cloudflare says the hostname is proven theirs. */
export async function immichServerByHostname(env: ShardEnv, hostname: string, actorId: string): Promise<{ server: ImmichServerRow; ctx: TenantContext } | null> {
  const server = await controlDb(env)
    .prepare("SELECT s.* FROM immich_hostname h JOIN immich_server s ON s.id = h.server_id AND s.tenant_id = h.tenant_id WHERE h.hostname = ? AND h.state = 'active' AND s.state <> 'deleted'")
    .bind(hostname)
    .first<ImmichServerRow>();
  if (!server) return null;
  const ctx = await contextForTenant(env, server.tenant_id, actorId);
  return ctx ? { server, ctx } : null;
}

/**
 * Frees a hostname that nobody has a right to keep: its server is deleted, or it
 * was claimed before `before` and never proven, which would otherwise keep its
 * real owner out. Whichever workspace had it is not said. Answers what to give
 * back to Cloudflare, or null when there was nothing to free.
 */
export async function freeImmichHostname(env: ShardEnv, hostname: string, before: number): Promise<{ providerId: string | null } | null> {
  const row = await controlDb(env)
    .prepare("DELETE FROM immich_hostname WHERE hostname = ?1 AND ((state = 'pending' AND created_at < ?2) OR server_id IN (SELECT id FROM immich_server WHERE state = 'deleted')) RETURNING provider_id")
    .bind(hostname, before)
    .first<{ provider_id: string | null }>();
  return row && { providerId: row.provider_id };
}

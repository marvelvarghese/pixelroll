import { controlDb, controlScope, indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

// Who may see which photos (photos-api design §1). Belonging to the workspace
// opens nothing by itself. A person sees
//   - what they own, and what is in a library they are a member of;
//   - what is in an album they own or that is shared with them;
//   - the timeline of a partner who shares with them.
// Locked photos are their owner's alone. The rule is one SQL condition, used
// by every read that names assets.

export type LibraryRole = "owner" | "editor" | "viewer";

/** A person, and the libraries they are a member of. Made only by `viewerOf`. */
export interface Viewer {
  readonly userId: string;
  readonly libraries: ReadonlyMap<string, LibraryRole>;
  /** The libraries this request is about, when it is not about all of them. */
  readonly scope?: readonly string[];
}

export async function viewerOf(env: ShardEnv, ctx: TenantContext, userId: string = ctx.actorId): Promise<Viewer> {
  const all = await allLibraries(env, ctx, userId);
  const scope = env.LIBRARY_SCOPE;
  return scope ? { userId, scope, libraries: new Map([...all.libraries].filter(([id]) => scope.includes(id))) } : all;
}

/** Whatever the request is about: being in no library at all is another thing than being in none of these. */
async function allLibraries(env: ShardEnv, ctx: TenantContext, userId: string): Promise<Viewer> {
  const rows = await controlDb(env)
    .prepare("SELECT library_id, role FROM photos_library_member WHERE tenant_id = ? AND user_id = ?")
    .bind(ctx.tenantId, userId)
    .all<{ library_id: string; role: LibraryRole }>();
  return { userId, libraries: new Map(rows.results.map((r) => [r.library_id, r.role])) };
}

/** Libraries a person may change: whose trash they may go through, too. */
export const editingOf = (viewer: Viewer): string[] => [...viewer.libraries].filter(([, role]) => role !== "viewer").map(([id]) => id);

const OWN_LIBRARY = [
  "INSERT INTO photos_library (id, tenant_id, name, created_at) SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM photos_library_member WHERE tenant_id = ?2 AND user_id = ?5)",
  "INSERT INTO photos_library_member (tenant_id, library_id, user_id, role) SELECT tenant_id, id, ?3, 'owner' FROM photos_library WHERE id = ?1 AND tenant_id = ?2",
] as const;

/** Makes a library a person's own, if they are in none. One statement decides, so two first visits at once make one. */
function ownLibrary(db: D1Database, ctx: TenantContext, v: { id: string; name: string; now: number; userId: string }): D1PreparedStatement[] {
  return [db.prepare(OWN_LIBRARY[0]).bind(v.id, ctx.tenantId, v.name, v.now, v.userId), db.prepare(OWN_LIBRARY[1]).bind(v.id, ctx.tenantId, v.userId)];
}

/**
 * For someone in no library: a library of their own. But a workspace from
 * before libraries were private had one for everyone in it, and whoever added
 * photos to that one stays in it, as an editor, so that they keep them.
 */
export async function ensureLibrary(env: ShardEnv, ctx: TenantContext, v: { id: string; name: string; now: number; userId?: string }): Promise<void> {
  const db = controlDb(env);
  const userId = v.userId ?? ctx.actorId;
  if ((await allLibraries(env, ctx, userId)).libraries.size > 0) return;
  const added = await indexDb(env, ctx.shardId).prepare("SELECT DISTINCT library_id FROM photos_asset WHERE tenant_id = ? AND owner_id = ?").bind(ctx.tenantId, userId).all<{ library_id: string }>();
  await db.batch([
    db
      .prepare("INSERT OR IGNORE INTO photos_library_member (tenant_id, library_id, user_id, role) SELECT tenant_id, id, ?2, 'editor' FROM photos_library WHERE tenant_id = ?1 AND id IN (SELECT value FROM json_each(?3))")
      .bind(ctx.tenantId, userId, JSON.stringify(added.results.map((r) => r.library_id))),
    ...ownLibrary(db, ctx, { ...v, userId }),
  ]);
}

/**
 * Takes a person out of a library. They get one of their own in the same step
 * if it was their only one: being in none is what `ensureLibrary` takes for
 * someone from before, and it would let them back in.
 */
export async function leaveLibrary(env: ShardEnv, ctx: TenantContext, v: { libraryId: string; userId: string; id: string; name: string; now: number }): Promise<void> {
  const db = controlDb(env);
  await db.batch([db.prepare("DELETE FROM photos_library_member WHERE tenant_id = ? AND library_id = ? AND user_id = ? AND role <> 'owner'").bind(ctx.tenantId, v.libraryId, v.userId), ...ownLibrary(db, ctx, v)]);
}

/** The condition on `a` (photos_asset), and its parameters after the tenant (?1): person (?2), libraries (?3), and those they may change (?4), whose trash they see. */
export const READABLE = `(
  a.owner_id = ?2
  OR (a.visibility <> 'locked' AND a.library_id IN (SELECT value FROM json_each(?3)) AND (a.trashed_at IS NULL OR a.library_id IN (SELECT value FROM json_each(?4))))
  OR (a.visibility <> 'locked' AND a.trashed_at IS NULL AND EXISTS (
        SELECT 1 FROM photos_album_asset x JOIN photos_album b ON b.id = x.album_id
        WHERE x.asset_id = a.id AND x.tenant_id = ?1 AND b.tenant_id = ?1
          AND (b.owner_id = ?2 OR EXISTS (SELECT 1 FROM photos_album_member m WHERE m.album_id = b.id AND m.user_id = ?2 AND m.tenant_id = ?1))))
  OR (a.visibility = 'timeline' AND a.trashed_at IS NULL AND EXISTS (
        SELECT 1 FROM photos_partner p WHERE p.tenant_id = ?1 AND p.sharer_id = a.owner_id AND p.shared_with_id = ?2))
)`;

export function readableParams(ctx: TenantContext, viewer: Viewer): [string, string, string, string] {
  return [ctx.tenantId, viewer.userId, JSON.stringify([...viewer.libraries.keys()]), JSON.stringify(editingOf(viewer))];
}

/** `AND` the request's libraries, when it is about some only: the condition on `a`, and its parameter. */
export function inScope(env: ShardEnv, param: string): { sql: string; params: string[] } {
  return env.LIBRARY_SCOPE ? { sql: ` AND a.library_id IN (SELECT value FROM json_each(${param}))`, params: [JSON.stringify(env.LIBRARY_SCOPE)] } : { sql: "", params: [] };
}

/** Of these assets, the rows this person may see. */
export async function readableAssets<R = Record<string, unknown>>(env: ShardEnv, ctx: TenantContext, viewer: Viewer, ids: string[]): Promise<R[]> {
  if (ids.length === 0) return [];
  const scope = inScope(env, "?6");
  const res = await indexDb(env, ctx.shardId)
    .prepare(`SELECT a.* FROM photos_asset a WHERE a.tenant_id = ?1 AND a.id IN (SELECT value FROM json_each(?5)) AND ${READABLE}${scope.sql}`)
    .bind(...readableParams(ctx, viewer), JSON.stringify(ids), ...scope.params)
    .all<R>();
  return res.results;
}

/** Of these assets, the ones this person may change or share on: their own, and any in a library they own or edit. Never someone else's locked photo. */
export async function editableAssets<R = Record<string, unknown>>(env: ShardEnv, ctx: TenantContext, viewer: Viewer, ids: string[]): Promise<R[]> {
  if (ids.length === 0) return [];
  const scope = inScope(env, "?5");
  const res = await indexDb(env, ctx.shardId)
    .prepare(
      "SELECT a.* FROM photos_asset a WHERE a.tenant_id = ?1 AND a.id IN (SELECT value FROM json_each(?4)) " +
        "AND (a.owner_id = ?2 OR (a.visibility <> 'locked' AND a.library_id IN (SELECT value FROM json_each(?3))))" +
        scope.sql,
    )
    .bind(ctx.tenantId, viewer.userId, JSON.stringify(editingOf(viewer)), JSON.stringify(ids), ...scope.params)
    .all<R>();
  return res.results;
}

/** Of these libraries, those that are encrypted in people's own apps (PXP-13), and with which key. */
export async function encryptedOf(env: ShardEnv, ctx: TenantContext, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await controlScope(env, ctx).select<{ library_id: string; key_id: string }>("photos_library_encryption", { library_id: { in: ids }, withdrawn_at: null }, { columns: ["library_id", "key_id"] });
  return new Map(rows.map((r) => [r.library_id, r.key_id]));
}

/** Photos of a library that are not encrypted, the oldest first. Asked of one that is, where there should be none. */
export async function plainAssets<R = Record<string, unknown>>(env: ShardEnv, ctx: TenantContext, libraryId: string, limit: number): Promise<R[]> {
  const res = await indexDb(env, ctx.shardId)
    .prepare("SELECT a.* FROM photos_asset a WHERE a.tenant_id = ?1 AND a.library_id = ?2 AND NOT EXISTS (SELECT 1 FROM photos_asset_encryption e WHERE e.asset_id = a.id AND e.tenant_id = ?1) ORDER BY a.created_at, a.id LIMIT ?3")
    .bind(ctx.tenantId, libraryId, limit)
    .all<R>();
  return res.results;
}

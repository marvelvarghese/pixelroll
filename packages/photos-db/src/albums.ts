import { controlDb, indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

// Albums with what is in them (photos-api design §1; PXA-6). The joins and
// counts the general scope does not do; the same rule holds: every statement
// carries the tenant of a context that only resolve.ts can make.

export type AlbumRole = "owner" | "editor" | "viewer";

export interface AlbumRow {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  cover_asset_id: string | null;
  created_at: number;
  updated_at: number;
  role: AlbumRole;
  activity: number;
  sort: "asc" | "desc";
  /** Photos a member can see: not in the trash, not locked. */
  n: number;
  first_at: number | null;
  last_at: number | null;
  newest: string | null;
  /** The cover its owner chose, while the album still shows it. */
  chosen: string | null;
  members: number;
}

const SHOWN = "a.trashed_at IS NULL AND a.visibility <> 'locked'";
/** The request's libraries (`LIBRARY_SCOPE`): always the ninth parameter, null for all of them. */
const SCOPE = "(?9 IS NULL OR a.library_id IN (SELECT value FROM json_each(?9)))";
const COLUMNS = `b.id, b.owner_id, b.name, b.description, b.cover_asset_id, b.created_at, b.updated_at,
  coalesce(s.activity, 1) AS activity, coalesce(s.sort, 'desc') AS sort,
  (SELECT count(*) FROM photos_album_member y WHERE y.album_id = b.id) AS members,
  c.n, c.first_at, c.last_at,
  (SELECT a.id FROM photos_album_asset x JOIN photos_asset a ON a.id = x.asset_id WHERE x.album_id = b.id AND ${SHOWN} AND ${SCOPE} ORDER BY a.taken_at DESC, a.id DESC LIMIT 1) AS newest,
  (SELECT a.id FROM photos_album_asset x JOIN photos_asset a ON a.id = x.asset_id WHERE x.album_id = b.id AND x.asset_id = b.cover_asset_id AND ${SHOWN} AND ${SCOPE}) AS chosen`;
const COUNTS = `(SELECT x.album_id, count(*) AS n, min(a.taken_at) AS first_at, max(a.taken_at) AS last_at
  FROM photos_album_asset x JOIN photos_asset a ON a.id = x.asset_id WHERE x.tenant_id = ?1 AND ${SHOWN} AND ${SCOPE} AND x.album_id IN (SELECT id FROM mine) GROUP BY x.album_id)`;
/** An album of photos from other libraries only is not this request's; an empty one is. */
const HERE = `(?9 IS NULL OR NOT EXISTS (SELECT 1 FROM photos_album_asset x WHERE x.album_id = b.id)
  OR EXISTS (SELECT 1 FROM photos_album_asset x JOIN photos_asset a ON a.id = x.asset_id WHERE x.album_id = b.id AND ${SCOPE}))`;

export class Albums {
  private readonly db: D1Database;

  private readonly scope: string | null;

  constructor(
    env: ShardEnv,
    private readonly ctx: TenantContext,
  ) {
    this.db = indexDb(env, ctx.shardId);
    this.scope = env.LIBRARY_SCOPE ? JSON.stringify(env.LIBRARY_SCOPE) : null;
  }

  /** The tenant, then these, then the scope as the ninth. */
  private bound(...params: (string | number)[]): (string | number | null)[] {
    return [this.ctx.tenantId, ...params, ...Array<null>(7 - params.length).fill(null), this.scope];
  }

  private async query(mine: string, ...params: (string | number)[]): Promise<AlbumRow[]> {
    const res = await this.db
      .prepare(
        `WITH mine (id, role) AS (${mine}) SELECT ${COLUMNS}, mine.role FROM mine JOIN photos_album b ON b.id = mine.id
         LEFT JOIN photos_album_setting s ON s.album_id = b.id LEFT JOIN ${COUNTS} c ON c.album_id = b.id
         WHERE b.tenant_id = ?1 AND ${HERE} ORDER BY coalesce(c.last_at, b.created_at) DESC, b.id DESC`,
      )
      .bind(...this.bound(...params))
      .all<AlbumRow>();
    return res.results.map((r) => ({ ...r, n: r.n ?? 0 }));
  }

  /** Albums a person owns or is a member of; with an asset, only those it is in. */
  list(userId: string, assetId?: string): Promise<AlbumRow[]> {
    const withAsset = assetId ? " AND EXISTS (SELECT 1 FROM photos_album_asset z WHERE z.album_id = b.id AND z.asset_id = ?3 AND z.tenant_id = ?1)" : "";
    return this.query(
      `SELECT b.id, 'owner' FROM photos_album b WHERE b.tenant_id = ?1 AND b.owner_id = ?2${withAsset}
       UNION ALL SELECT b.id, m.role FROM photos_album_member m JOIN photos_album b ON b.id = m.album_id WHERE m.tenant_id = ?1 AND m.user_id = ?2 AND b.owner_id <> ?2${withAsset}`,
      userId,
      ...(assetId ? [assetId] : []),
    );
  }

  /** An album as this person sees it; null when it is not theirs to see. */
  async get(id: string, userId: string): Promise<AlbumRow | null> {
    const rows = await this.query(
      `SELECT b.id, CASE WHEN b.owner_id = ?2 THEN 'owner' ELSE (SELECT m.role FROM photos_album_member m WHERE m.album_id = b.id AND m.user_id = ?2 AND m.tenant_id = ?1) END
       FROM photos_album b WHERE b.tenant_id = ?1 AND b.id = ?3`,
      userId,
      id,
    );
    return rows[0]?.role ? rows[0] : null;
  }

  /** A page of an album's photos by when they were taken; `after` is the last one of the page before. */
  async assets<R extends { id: string; taken_at: number }>(id: string, opts: { limit: number; order: "asc" | "desc"; after?: { takenAt: number; id: string } | null }): Promise<R[]> {
    const [op, dir] = opts.order === "asc" ? [">", "ASC"] : ["<", "DESC"];
    const res = await this.db
      .prepare(
        `SELECT a.* FROM photos_album_asset x JOIN photos_asset a ON a.id = x.asset_id
         WHERE x.tenant_id = ?1 AND x.album_id = ?2 AND a.tenant_id = ?1 AND ${SHOWN} AND ${SCOPE}${opts.after ? ` AND (a.taken_at, a.id) ${op} (?4, ?5)` : ""}
         ORDER BY a.taken_at ${dir}, a.id ${dir} LIMIT ?3`,
      )
      .bind(...this.bound(id, opts.limit, ...(opts.after ? [opts.after.takenAt, opts.after.id] : [])))
      .all<R>();
    return res.results;
  }

  /** Of these assets, the ones an album shows (a photo in the trash is in it, but not shown). */
  async shown<R = Record<string, unknown>>(id: string, assetIds: string[]): Promise<R[]> {
    const res = await this.db
      .prepare(`SELECT a.* FROM photos_album_asset x JOIN photos_asset a ON a.id = x.asset_id WHERE x.tenant_id = ?1 AND x.album_id = ?2 AND a.tenant_id = ?1 AND a.id IN (SELECT value FROM json_each(?3)) AND ${SHOWN} AND ${SCOPE}`)
      .bind(...this.bound(id, JSON.stringify(assetIds)))
      .all<R>();
    return res.results;
  }

  /** Likes and comments counted for an album, or a photo in it. */
  async activityCounts(id: string, assetId?: string): Promise<{ likes: number; comments: number }> {
    const row = await this.db
      .prepare(`SELECT sum(kind = 'like') AS likes, sum(kind = 'comment') AS comments FROM photos_activity v WHERE tenant_id = ?1 AND album_id = ?2${assetId ? " AND asset_id = ?3" : ""}
        AND (?9 IS NULL OR v.asset_id IS NULL OR EXISTS (SELECT 1 FROM photos_asset a WHERE a.id = v.asset_id AND ${SCOPE}))`)
      .bind(...this.bound(id, ...(assetId ? [assetId] : [])))
      .first<{ likes: number | null; comments: number | null }>();
    return { likes: row?.likes ?? 0, comments: row?.comments ?? 0 };
  }
}

export interface SharedLinkRow {
  id: string;
  tenant_id: string;
  owner_id: string;
  kind: "album" | "individual";
  album_id: string | null;
  password_hash: string | null;
  description: string | null;
  allow_upload: number;
  allow_download: number;
  show_metadata: number;
  uploads: number;
  misses: number;
  refuse_until: number | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
}

/** A shared link by the hash of its key, across tenants: how a visitor's request finds its tenant. */
export async function sharedLinkByKey(env: ShardEnv, keyHash: string): Promise<SharedLinkRow | null> {
  return controlDb(env).prepare("SELECT * FROM photos_shared_link WHERE key_hash = ?").bind(keyHash).first<SharedLinkRow>();
}

/** Counts one visitor's upload against the link's limit; false when it is used up. */
export async function takeLinkUpload(env: ShardEnv, ctx: TenantContext, linkId: string, limit: number): Promise<boolean> {
  const res = await controlDb(env).prepare("UPDATE photos_shared_link SET uploads = uploads + 1 WHERE tenant_id = ? AND id = ? AND allow_upload = 1 AND uploads < ?").bind(ctx.tenantId, linkId, limit).run();
  return (res.meta.changes ?? 0) > 0;
}

/**
 * Takes one of a link's tries at its password; false while it refuses them.
 * After `most` without a right one it refuses until `refuseUntil`. One
 * statement both asks and counts, so guesses sent all at once are all counted.
 */
export async function takeLinkTry(env: ShardEnv, ctx: TenantContext, linkId: string, most: number, now: number, refuseUntil: number): Promise<boolean> {
  const res = await controlDb(env)
    .prepare(
      "UPDATE photos_shared_link SET misses = CASE WHEN misses + 1 >= ?3 THEN 0 ELSE misses + 1 END, refuse_until = CASE WHEN misses + 1 >= ?3 THEN ?5 ELSE NULL END " +
        "WHERE tenant_id = ?1 AND id = ?2 AND (refuse_until IS NULL OR refuse_until <= ?4)",
    )
    .bind(ctx.tenantId, linkId, most, now, refuseUntil)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

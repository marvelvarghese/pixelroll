import { indexDb, type ShardEnv } from "./resolve.js";
import { TenancyError } from "./schema.js";
import type { TenantContext } from "./scope.js";

// Asking for many photos at once: a timeline, an archive, a search (photos-api
// design §2). Every question starts from whose photos may be in the answer:
// the libraries the caller found the person to be a member of, and the
// partners whose timeline they see.

export interface AssetFilter {
  /** Libraries whose photos are in the answer. */
  libraryIds: string[];
  /** People whose timeline is in it too. */
  partnerIds?: string[];
  /** Who is asking: another person's locked photos are never in it. */
  userId: string;
  visibility?: "timeline" | "archive" | "hidden" | "locked";
  /** In the trash, or not (the default). */
  trashed?: boolean;
  favourite?: boolean;
  kinds?: string[];
  takenFrom?: number;
  takenBefore?: number;
}

export interface AssetPage {
  order: "asc" | "desc";
  limit: number;
  /** The last photo of the page before. */
  after?: { takenAt: number; id: string } | null;
}

type Param = string | number;

export class AssetQuery {
  private readonly db: D1Database;

  constructor(
    env: ShardEnv,
    private readonly ctx: TenantContext,
  ) {
    this.db = indexDb(env, ctx.shardId);
  }

  private where(f: AssetFilter): { sql: string; params: Param[] } {
    const params: Param[] = [];
    const p = (v: Param) => (params.push(v), "?");
    const list = (v: string[]) => `(SELECT value FROM json_each(${p(JSON.stringify(v))}))`;
    const parts = [`a.tenant_id = ${p(this.ctx.tenantId)}`];
    const own = `a.library_id IN ${list(f.libraryIds)} AND (a.visibility <> 'locked' OR a.owner_id = ${p(f.userId)})`;
    parts.push(f.partnerIds?.length ? `((${own}) OR (a.owner_id IN ${list(f.partnerIds)} AND a.visibility = 'timeline' AND a.trashed_at IS NULL))` : own);
    if (f.visibility) parts.push(`a.visibility = ${p(f.visibility)}`);
    parts.push(f.trashed ? "a.trashed_at IS NOT NULL" : "a.trashed_at IS NULL");
    if (f.favourite !== undefined) parts.push(`a.favourite = ${p(f.favourite ? 1 : 0)}`);
    if (f.kinds?.length) parts.push(`a.kind IN ${list(f.kinds)}`);
    if (f.takenFrom !== undefined) parts.push(`a.taken_at >= ${p(f.takenFrom)}`);
    if (f.takenBefore !== undefined) parts.push(`a.taken_at < ${p(f.takenBefore)}`);
    return { sql: parts.join(" AND "), params };
  }

  /** How many photos in each month (UTC), newest first. */
  async buckets(f: AssetFilter): Promise<{ bucket: string; n: number }[]> {
    const w = this.where(f);
    const res = await this.db
      .prepare(`SELECT strftime('%Y-%m', a.taken_at / 1000, 'unixepoch') AS bucket, count(*) AS n FROM photos_asset a WHERE ${w.sql} GROUP BY 1 ORDER BY 1 DESC`)
      .bind(...w.params)
      .all<{ bucket: string; n: number }>();
    return res.results;
  }

  async page<R extends { id: string; taken_at: number }>(f: AssetFilter, o: AssetPage): Promise<R[]> {
    if (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > 1000) throw new TenancyError("limit must be 1..1000");
    const w = this.where(f);
    const [op, dir] = o.order === "asc" ? [">", "ASC"] : ["<", "DESC"];
    if (o.after) {
      w.sql += ` AND (a.taken_at, a.id) ${op} (?, ?)`;
      w.params.push(o.after.takenAt, o.after.id);
    }
    const res = await this.db.prepare(`SELECT a.* FROM photos_asset a WHERE ${w.sql} ORDER BY a.taken_at ${dir}, a.id ${dir} LIMIT ?`).bind(...w.params, o.limit).all<R>();
    return res.results;
  }
}

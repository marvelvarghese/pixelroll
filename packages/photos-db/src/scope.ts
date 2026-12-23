import { columnsOf, TenancyError, type ControlTable, type IndexTable, type Table } from "./schema.js";

// The tenancy layer (design §1.5). D1 has no row-level security, so tenancy is
// enforced here: every query this module builds carries `tenant_id = ?` bound
// to the TenantContext's tenant, which only `resolveTenant` (from the
// authenticated actor's org and project) can make. Callers never write SQL;
// the photos workers' lint rule forbids `.prepare(` outside this package.

declare const brand: unique symbol;

/** Who is asking, for which tenant. Made only by `resolveTenant`. */
export interface TenantContext {
  readonly tenantId: string;
  readonly shardId: number;
  readonly orgId: string;
  readonly actorId: string;
  readonly [brand]: true;
}

/** @internal: resolve.ts is the only caller. */
export function makeContext(v: { tenantId: string; shardId: number; orgId: string; actorId: string }): TenantContext {
  return Object.freeze({ ...v }) as TenantContext;
}

export type Scalar = string | number | null;
export type Condition = Scalar | { lt?: number | string; lte?: number | string; gt?: number | string; gte?: number | string; in?: Scalar[]; not?: Scalar };
export type Where = Record<string, Condition>;

export interface SelectOptions {
  columns?: string[];
  orderBy?: [string, "asc" | "desc"][];
  limit?: number;
  /** The row a page starts after, by columns that order it: `(a, b) < (x, y)`, or `>` going up. */
  past?: { columns: string[]; values: Scalar[]; going: "down" | "up" };
}

function checkColumn(table: Table, col: string): string {
  if (!columnsOf(table).includes(col)) throw new TenancyError(`unknown column ${table}.${col}`);
  return col;
}

function whereSql(table: Table, ctx: TenantContext, where: Where): { sql: string; params: Scalar[] } {
  if ("tenant_id" in where) throw new TenancyError("tenant_id comes from the context, never from the caller");
  const parts = ["tenant_id = ?"];
  const params: Scalar[] = [ctx.tenantId];
  for (const [col, cond] of Object.entries(where)) {
    checkColumn(table, col);
    if (cond === null) {
      parts.push(`${col} IS NULL`);
    } else if (typeof cond !== "object") {
      parts.push(`${col} = ?`);
      params.push(cond);
    } else {
      const ops: [keyof typeof cond, string][] = [["lt", "<"], ["lte", "<="], ["gt", ">"], ["gte", ">="]];
      for (const [k, op] of ops) {
        if (cond[k] !== undefined) {
          parts.push(`${col} ${op} ?`);
          params.push(cond[k] as Scalar);
        }
      }
      if (cond.in !== undefined) {
        // One parameter whatever the length: D1 takes at most 100 in a query.
        parts.push(`${col} IN (SELECT value FROM json_each(?))`);
        params.push(JSON.stringify(cond.in));
      }
      if (cond.not !== undefined) {
        if (cond.not === null) parts.push(`${col} IS NOT NULL`);
        else {
          parts.push(`${col} <> ?`);
          params.push(cond.not);
        }
      }
    }
  }
  return { sql: parts.join(" AND "), params };
}

/** Tenant-scoped access to one D1 database (the control shard or the tenant's index shard). */
export class TenantScope<T extends Table> {
  constructor(
    private readonly db: D1Database,
    readonly ctx: TenantContext,
    private readonly tables: readonly T[],
  ) {}

  private table(t: T): T {
    if (!this.tables.includes(t)) throw new TenancyError(`${t} is not in this shard`);
    return t;
  }

  async select<R = Record<string, unknown>>(t: T, where: Where = {}, opts: SelectOptions = {}): Promise<R[]> {
    const table = this.table(t);
    const cols = (opts.columns ?? ["*"]).map((c) => (c === "*" ? c : checkColumn(table, c))).join(", ");
    const w = whereSql(table, this.ctx, where);
    let sql = `SELECT ${cols} FROM ${table} WHERE ${w.sql}`;
    if (opts.past) {
      const { columns, values, going } = opts.past;
      if (columns.length === 0 || columns.length !== values.length) throw new TenancyError("a page needs a value for each column");
      sql += ` AND (${columns.map((c) => checkColumn(table, c)).join(", ")}) ${going === "down" ? "<" : ">"} (${values.map(() => "?").join(", ")})`;
      w.params.push(...values);
    }
    if (opts.orderBy?.length) {
      sql += ` ORDER BY ${opts.orderBy.map(([c, d]) => `${checkColumn(table, c)} ${d === "desc" ? "DESC" : "ASC"}`).join(", ")}`;
    }
    if (opts.limit !== undefined) {
      if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 1000) throw new TenancyError("limit must be 1..1000");
      sql += ` LIMIT ${opts.limit}`;
    }
    const res = await this.db.prepare(sql).bind(...w.params).all<R>();
    return res.results;
  }

  async first<R = Record<string, unknown>>(t: T, where: Where = {}, opts: SelectOptions = {}): Promise<R | null> {
    const rows = await this.select<R>(t, where, { ...opts, limit: 1 });
    return rows[0] ?? null;
  }

  async count(t: T, where: Where = {}): Promise<number> {
    const table = this.table(t);
    const w = whereSql(table, this.ctx, where);
    const row = await this.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${w.sql}`).bind(...w.params).first<{ n: number }>();
    return row?.n ?? 0;
  }

  /** Inserts a row for this tenant; tenant_id is set here and may not be passed. */
  insertStatement(t: T, row: Record<string, Scalar>): D1PreparedStatement {
    const table = this.table(t);
    if ("tenant_id" in row) throw new TenancyError("tenant_id comes from the context, never from the caller");
    const cols = ["tenant_id", ...Object.keys(row).map((c) => checkColumn(table, c))];
    const params = [this.ctx.tenantId, ...Object.values(row)];
    return this.db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...params);
  }

  async insert(t: T, row: Record<string, Scalar>): Promise<void> {
    await this.insertStatement(t, row).run();
  }

  updateStatement(t: T, where: Where, patch: Record<string, Scalar>): D1PreparedStatement {
    const table = this.table(t);
    if ("tenant_id" in patch) throw new TenancyError("tenant_id cannot be changed");
    const keys = Object.keys(patch).map((c) => checkColumn(table, c));
    if (keys.length === 0) throw new TenancyError("empty update");
    const w = whereSql(table, this.ctx, where);
    return this.db
      .prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE ${w.sql}`)
      .bind(...Object.values(patch), ...w.params);
  }

  /** Returns the number of rows changed; rows of other tenants are never touched. */
  async update(t: T, where: Where, patch: Record<string, Scalar>): Promise<number> {
    const res = await this.updateStatement(t, where, patch).run();
    return res.meta.changes ?? 0;
  }

  /**
   * Inserts many rows of one shape in one statement: a Worker may send D1 only
   * so many in a request. With `skip`, rows whose key is taken are left as they are.
   */
  insertManyStatement(t: T, rows: Record<string, Scalar>[], opts: { skip?: boolean } = {}): D1PreparedStatement {
    const table = this.table(t);
    const cols = Object.keys(rows[0] ?? {}).map((c) => checkColumn(table, c));
    if (cols.length === 0 || cols.includes("tenant_id")) throw new TenancyError("insertMany needs rows, and tenant_id comes from the context");
    const values = rows.map((r) => cols.map((c) => r[c] ?? null));
    return this.db
      .prepare(`INSERT ${opts.skip ? "OR IGNORE " : ""}INTO ${table} (tenant_id, ${cols.join(", ")}) SELECT ?, ${cols.map((_, i) => `value ->> ${i}`).join(", ")} FROM json_each(?)`)
      .bind(this.ctx.tenantId, JSON.stringify(values));
  }

  /**
   * Inserts a row only while what it stands on is there: each of `exists` finds
   * a row, and none of `absent` does. Decided in the one statement, so a photo
   * deleted a moment ago gets no new copies.
   */
  insertWhenStatement(t: T, row: Record<string, Scalar>, when: { exists?: [T, Where][]; absent?: [T, Where][] }): D1PreparedStatement {
    const table = this.table(t);
    if ("tenant_id" in row) throw new TenancyError("tenant_id comes from the context, never from the caller");
    const cols = Object.keys(row).map((c) => checkColumn(table, c));
    const params: Scalar[] = [this.ctx.tenantId, ...Object.values(row)];
    const conditions = [...(when.exists ?? []).map((w) => ["EXISTS", w] as const), ...(when.absent ?? []).map((w) => ["NOT EXISTS", w] as const)].map(([op, [other, where]]) => {
      const w = whereSql(this.table(other), this.ctx, where);
      params.push(...w.params);
      return `${op} (SELECT 1 FROM ${other} WHERE ${w.sql})`;
    });
    if (conditions.length === 0) throw new TenancyError("insertWhen needs a condition");
    return this.db.prepare(`INSERT INTO ${table} (tenant_id, ${cols.join(", ")}) SELECT ?, ${cols.map(() => "?").join(", ")} WHERE ${conditions.join(" AND ")}`).bind(...params);
  }

  /** `upsertStatement` for many rows of one shape. */
  upsertManyStatement(t: T, key: string[], rows: Record<string, Scalar>[]): D1PreparedStatement {
    const table = this.table(t);
    const cols = Object.keys(rows[0] ?? {}).map((c) => checkColumn(table, c));
    const rest = cols.filter((c) => !key.includes(c));
    if (cols.length === 0 || cols.includes("tenant_id") || rest.length === 0 || key.some((k) => !cols.includes(k))) throw new TenancyError("upsertMany needs rows with their key and something to set");
    // `WHERE true`: without it SQLite reads ON CONFLICT as part of a join.
    return this.db
      .prepare(
        `INSERT INTO ${table} (tenant_id, ${cols.join(", ")}) SELECT ?, ${cols.map((_, i) => `value ->> ${i}`).join(", ")} FROM json_each(?) WHERE true ` +
          `ON CONFLICT (${key.join(", ")}) DO UPDATE SET ${rest.map((c) => `${c} = excluded.${c}`).join(", ")} WHERE tenant_id = excluded.tenant_id`,
      )
      .bind(this.ctx.tenantId, JSON.stringify(rows.map((r) => cols.map((c) => r[c] ?? null))));
  }

  /** Inserts a row, or changes the one with the same key; another tenant's row is never touched. */
  upsertStatement(t: T, key: string[], row: Record<string, Scalar>): D1PreparedStatement {
    const table = this.table(t);
    if ("tenant_id" in row) throw new TenancyError("tenant_id comes from the context, never from the caller");
    const cols = Object.keys(row).map((c) => checkColumn(table, c));
    const rest = cols.filter((c) => !key.includes(c));
    if (key.some((k) => k !== "tenant_id" && !cols.includes(k)) || rest.length === 0) throw new TenancyError("upsert needs its key and something to set");
    return this.db
      .prepare(
        `INSERT INTO ${table} (tenant_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")}) ` +
          `ON CONFLICT (${key.join(", ")}) DO UPDATE SET ${rest.map((c) => `${c} = excluded.${c}`).join(", ")} WHERE tenant_id = excluded.tenant_id`,
      )
      .bind(this.ctx.tenantId, ...Object.values(row));
  }

  deleteStatement(t: T, where: Where): D1PreparedStatement {
    const table = this.table(t);
    const w = whereSql(table, this.ctx, where);
    return this.db.prepare(`DELETE FROM ${table} WHERE ${w.sql}`).bind(...w.params);
  }

  async delete(t: T, where: Where): Promise<number> {
    const res = await this.deleteStatement(t, where).run();
    return res.meta.changes ?? 0;
  }

  /**
   * Adds `delta` to a library's month bucket (index shard), creating the row
   * on first use and never going below zero. The timeline's first call reads
   * these counts instead of grouping assets (PX-7).
   */
  bucketDelta(libraryId: string, bucket: string, delta: number): D1PreparedStatement {
    this.table("photos_bucket_count" as T);
    if (!/^\d{4}-\d{2}$/.test(bucket) || !Number.isInteger(delta)) throw new TenancyError("bad bucket or delta");
    return this.db
      .prepare(
        "INSERT INTO photos_bucket_count (tenant_id, library_id, bucket, n) VALUES (?, ?, ?, max(0, ?)) " +
          "ON CONFLICT (library_id, bucket) DO UPDATE SET n = max(0, n + ?) WHERE tenant_id = ?",
      )
      .bind(this.ctx.tenantId, libraryId, bucket, delta, delta, this.ctx.tenantId);
  }

  /**
   * Notes the files of these photos for the trash of the storage they are on
   * (PXP-10). Goes in the batch that forgets the copies, before that: read and
   * written in one step, so a copy that lands at that moment is not missed. Of
   * a photo kept as shards, those: with enough of them it can be put together.
   * With `due` their days are over from the start, and a copy that was not found
   * where it should be is looked for once more: somebody wants all of them gone.
   */
  trashOriginals(assetIds: string[], now: number, opts: { due?: boolean } = {}): D1PreparedStatement {
    for (const t of ["photos_trash_file", "photos_replica", "photos_asset", "photos_shard", "photos_erasure", "photos_adopted_file"]) this.table(t as T);
    return this.db
      .prepare(
        "INSERT INTO photos_trash_file (id, tenant_id, connection_id, path, name, size_bytes, provider_checksum, locked_until, deleted_at) " +
          "SELECT 'bin_' || substr(r.id, 5), r.tenant_id, r.connection_id, r.path, substr(coalesce(a.original_name, r.path), 1, 200), CASE r.state WHEN 'missing' THEN 0 ELSE r.size_bytes END, CASE WHEN r.state IN ('suspect', 'missing') THEN NULL ELSE r.provider_checksum END, r.locked_until, ?2 " +
          "FROM photos_replica r LEFT JOIN photos_asset a ON a.id = r.asset_id AND a.tenant_id = r.tenant_id WHERE r.tenant_id = ?1 AND r.asset_id IN (SELECT value FROM json_each(?3)) AND (?4 = 1 OR r.state <> 'missing') " +
          // The person's own file stays where it is (PXM-1).
          "AND NOT EXISTS (SELECT 1 FROM photos_adopted_file f WHERE f.tenant_id = r.tenant_id AND f.connection_id = r.connection_id AND f.path = r.path) " +
          "UNION ALL SELECT 'bin_' || substr(h.id, 5), h.tenant_id, h.connection_id, h.path, substr(coalesce(a.original_name, h.asset_id), 1, 180) || '.' || (h.shard_index + 1) || 'of' || (e.k + e.m), CASE h.state WHEN 'missing' THEN 0 ELSE h.size_bytes END, CASE WHEN h.state IN ('suspect', 'missing') THEN NULL ELSE h.provider_checksum END, NULL, ?2 " +
          "FROM photos_shard h JOIN photos_erasure e ON e.asset_id = h.asset_id AND e.tenant_id = h.tenant_id LEFT JOIN photos_asset a ON a.id = h.asset_id AND a.tenant_id = h.tenant_id WHERE h.tenant_id = ?1 AND h.asset_id IN (SELECT value FROM json_each(?3)) AND (?4 = 1 OR h.state <> 'missing')",
      )
      .bind(this.ctx.tenantId, opts.due ? 0 : now, JSON.stringify(assetIds), opts.due ? 1 : 0);
  }

  /**
   * Counts a month bucket again from the assets a timeline shows. For changes
   * that may run twice or touch many assets, where a delta could be applied
   * twice; put it after the change, in the same batch.
   */
  bucketRecount(libraryId: string, bucket: string): D1PreparedStatement {
    this.table("photos_bucket_count" as T);
    const m = /^(\d{4})-(\d{2})$/.exec(bucket);
    if (!m) throw new TenancyError("bad bucket");
    const [year, month] = [Number(m[1]), Number(m[2])];
    return this.db
      .prepare(
        "INSERT INTO photos_bucket_count (tenant_id, library_id, bucket, n) " +
          "SELECT ?1, ?2, ?3, count(*) FROM photos_asset WHERE tenant_id = ?1 AND library_id = ?2 AND trashed_at IS NULL AND visibility = 'timeline' AND taken_at >= ?4 AND taken_at < ?5 " +
          "ON CONFLICT (library_id, bucket) DO UPDATE SET n = excluded.n WHERE tenant_id = excluded.tenant_id",
      )
      .bind(this.ctx.tenantId, libraryId, bucket, Date.UTC(year, month - 1, 1), Date.UTC(year, month, 1));
  }

  /**
   * Put first in a batch, it undoes the whole batch unless such a row is there
   * at that moment; `heldBack` tells that error from others.
   */
  onlyIfStatement(t: T, where: Where): D1PreparedStatement {
    const table = this.table(t);
    const w = whereSql(table, this.ctx, where);
    return this.db.prepare(`SELECT json(CASE WHEN EXISTS (SELECT 1 FROM ${table} WHERE ${w.sql}) THEN '1' ELSE 'changed' END)`).bind(...w.params);
  }

  /** Runs this scope's statements atomically (D1 batch); how many rows each changed. */
  async atomically(statements: D1PreparedStatement[]): Promise<number[]> {
    return (await this.db.batch(statements)).map((r) => r.meta?.changes ?? 0);
  }
}

/** Whether a batch was undone by its `onlyIfStatement`. */
export const heldBack = (err: unknown): boolean => /malformed JSON/i.test(String(err));

export type ControlScope = TenantScope<ControlTable>;
export type IndexScope = TenantScope<IndexTable>;

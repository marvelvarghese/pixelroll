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
        if (cond.in.length === 0) parts.push("0");
        else {
          parts.push(`${col} IN (${cond.in.map(() => "?").join(", ")})`);
          params.push(...cond.in);
        }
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

  /** Runs this scope's statements atomically (D1 batch). */
  async atomically(statements: D1PreparedStatement[]): Promise<void> {
    await this.db.batch(statements);
  }
}

export type ControlScope = TenantScope<ControlTable>;
export type IndexScope = TenantScope<IndexTable>;

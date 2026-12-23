import { indexDb, type ShardEnv } from "./resolve.js";
import { TenancyError } from "./schema.js";
import type { TenantContext } from "./scope.js";

// The file index of one connection (storage-hub design §1; PXH-11). It has its
// own class because it works on thousands of rows at a time, which the general
// scope does not. The same rule holds: every statement carries the tenant of a
// context that only resolve.ts can make.

export interface IndexedFile {
  ref: string;
  name: string;
  sizeBytes: number;
  checksum: string | null;
  checksumKind: string;
  modifiedAt: number | null;
}

/** One line of a folder: a file, or a folder with something in it. */
export type FolderLine = { kind: "folder"; name: string } | ({ kind: "file" } & IndexedFile);

/** Sorts after every character a name can have. */
const TOP = "\u{10FFFF}";
/** D1 takes 2 MB per bound value; this many files stay well under it. */
const PER_STATEMENT = 250;
const PER_DELETE = 5000;
const MINE = "tenant_id = ?1 AND connection_id = ?2";

export class FileIndex {
  constructor(
    private readonly db: D1Database,
    private readonly ctx: TenantContext,
    private readonly connectionId: string,
  ) {}

  private bind(sql: string, ...params: (string | number)[]): D1PreparedStatement {
    return this.db.prepare(sql).bind(this.ctx.tenantId, this.connectionId, ...params);
  }

  /** Adds files, or brings what is known about them up to date. */
  async save(files: IndexedFile[], scan: number): Promise<void> {
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < files.length; i += PER_STATEMENT) {
      const rows = files.slice(i, i + PER_STATEMENT).map((f) => [f.ref, f.name, f.sizeBytes, f.checksum, f.checksumKind, f.modifiedAt]);
      statements.push(
        this.bind(
          `INSERT INTO storage_file (tenant_id, connection_id, ref, name, size_bytes, checksum, checksum_kind, modified_at, scan)
           SELECT ?1, ?2, value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, ?4 FROM json_each(?3) WHERE true
           ON CONFLICT (tenant_id, connection_id, ref) DO UPDATE SET
             name = excluded.name, size_bytes = excluded.size_bytes, checksum = excluded.checksum,
             checksum_kind = excluded.checksum_kind, modified_at = excluded.modified_at, scan = excluded.scan`,
          JSON.stringify(rows),
          scan,
        ),
      );
    }
    if (statements.length) await this.db.batch(statements);
  }

  /** Drops files by their ref, or everything whose ref starts with a prefix. */
  async forget(gone: ({ path: string } | { pathPrefix: string })[]): Promise<void> {
    const refs = gone.flatMap((g) => ("path" in g ? [g.path] : []));
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < refs.length; i += PER_STATEMENT) {
      statements.push(this.bind(`DELETE FROM storage_file WHERE ${MINE} AND ref IN (SELECT value FROM json_each(?3))`, JSON.stringify(refs.slice(i, i + PER_STATEMENT))));
    }
    for (const g of gone) if ("pathPrefix" in g) statements.push(this.bind(`DELETE FROM storage_file WHERE ${MINE} AND ref >= ?3 AND ref < ?4`, g.pathPrefix, g.pathPrefix + TOP));
    for (let i = 0; i < statements.length; i += 50) await this.db.batch(statements.slice(i, i + 50));
  }

  /**
   * Drops a part of what listing `scan` did not see, or of everything when it is
   * null. False while there is more.
   */
  async sweep(scan: number | null): Promise<boolean> {
    const older = scan === null ? "" : " AND scan < ?4";
    const res = await this.bind(`DELETE FROM storage_file WHERE ${MINE} AND ref IN (SELECT ref FROM storage_file WHERE ${MINE}${older} LIMIT ?3)`, PER_DELETE, ...(scan === null ? [] : [scan])).run();
    return (res.meta.changes ?? 0) < PER_DELETE;
  }

  async count(): Promise<number> {
    return (await this.bind(`SELECT count(*) AS n FROM storage_file WHERE ${MINE}`).first<{ n: number }>())?.n ?? 0;
  }

  /**
   * Files over a size under a folder (its name with the last slash) that a camera
   * folder has nothing written down for, or whose time to be looked at again has
   * come. Not those changed after `before`: they may still be on their way.
   */
  async fresh(folder: string, cameraFolderId: string, opts: { over: number; before: number; now: number; limit: number }): Promise<(IndexedFile & { version: string; uploadId: string | null; attempts: number })[]> {
    const version = "f.size_bytes || ':' || coalesce(f.checksum, f.modified_at, '')";
    const res = await this.bind(
      `SELECT f.ref, f.name, f.size_bytes, f.checksum, f.checksum_kind, f.modified_at, ${version} AS version,
         CASE WHEN c.version = ${version} THEN c.upload_id END AS upload_id, CASE WHEN c.version = ${version} THEN c.attempts ELSE 0 END AS attempts
       FROM storage_file f LEFT JOIN photos_camera_file c ON c.tenant_id = f.tenant_id AND c.folder_id = ?5 AND c.ref = f.ref
       WHERE f.tenant_id = ?1 AND f.connection_id = ?2 AND f.name >= ?3 AND f.name < ?4 AND f.size_bytes > ?6 AND coalesce(f.modified_at, 0) < ?7
         AND (c.ref IS NULL OR c.version <> ${version} OR c.retry_at <= ?8)
       ORDER BY f.name LIMIT ?9`,
      folder,
      folder + TOP,
      cameraFolderId,
      opts.over,
      opts.before,
      opts.now,
      opts.limit,
    ).all<{ ref: string; name: string; size_bytes: number; checksum: string | null; checksum_kind: string; modified_at: number | null; version: string; upload_id: string | null; attempts: number | null }>();
    return res.results.map((r) => ({ ref: r.ref, name: r.name, sizeBytes: r.size_bytes, checksum: r.checksum, checksumKind: r.checksum_kind, modifiedAt: r.modified_at, version: r.version, uploadId: r.upload_id, attempts: r.attempts ?? 0 }));
  }

  /** Every file under a folder (its name with the last slash; "" for all), by name, after the last one of the page before. */
  async under(folder: string, after: { name: string; ref: string } | null, limit: number): Promise<IndexedFile[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new TenancyError("limit must be 1..1000");
    const res = await this.bind(
      `SELECT ref, name, size_bytes, checksum, checksum_kind, modified_at FROM storage_file
       WHERE ${MINE} AND name >= ?3 AND name < ?4 AND (name, ref) > (?5, ?6) ORDER BY name, ref LIMIT ?7`,
      folder,
      folder + TOP,
      after?.name ?? "",
      after?.ref ?? "",
      limit,
    ).all<{ ref: string; name: string; size_bytes: number; checksum: string | null; checksum_kind: string; modified_at: number | null }>();
    return res.results.map((r) => ({ ref: r.ref, name: r.name, sizeBytes: r.size_bytes, checksum: r.checksum, checksumKind: r.checksum_kind, modifiedAt: r.modified_at }));
  }

  /**
   * What is directly in a folder, by name: `prefix` is the folder with its last
   * slash, "" for the root, and can go on with the start of a name. A folder
   * with a million files in it costs one step, not a million rows: each step
   * seeks the first name after the one before it.
   */
  async browse(prefix: string, opts: { after?: string | null; limit: number }): Promise<{ lines: FolderLine[]; after: string | null }> {
    if (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 500) throw new TenancyError("limit must be 1..500");
    // Where a line's own name starts; SQLite counts characters, not UTF-16 units.
    const own = [...prefix.slice(0, prefix.lastIndexOf("/") + 1)].length + 1;
    const next = (from: string) => `(SELECT name FROM storage_file WHERE ${MINE} AND ${from} AND name < ?4 ORDER BY name LIMIT 1)`;
    // The folder a name is in, with its slash; '' for a file right here.
    const folder = (n: string) => `CASE WHEN instr(substr(${n}, ?5), '/') > 0 THEN substr(${n}, 1, ?5 - 1 + instr(substr(${n}, ?5), '/')) ELSE '' END`;
    const res = await this.bind(
      `WITH RECURSIVE step (name) AS (
         SELECT ${next("name >= ?3 AND name > ?6")}
         UNION ALL
         SELECT ${next(`name > CASE ${folder("step.name")} WHEN '' THEN step.name ELSE ${folder("step.name")} || ?7 END`)} FROM step WHERE step.name IS NOT NULL
         LIMIT ?8
       ), line AS MATERIALIZED (SELECT name, ${folder("name")} AS folder FROM step WHERE name IS NOT NULL)
       SELECT line.folder, line.name AS at, f.ref, f.name, f.size_bytes, f.checksum, f.checksum_kind, f.modified_at
       FROM line LEFT JOIN storage_file f ON line.folder = '' AND f.tenant_id = ?1 AND f.connection_id = ?2 AND f.name = line.name
       ORDER BY line.name, f.ref`,
      prefix,
      prefix + TOP,
      own,
      opts.after ?? "",
      TOP,
      opts.limit + 1,
    ).all<{ folder: string; at: string; ref: string; name: string; size_bytes: number; checksum: string | null; checksum_kind: string; modified_at: number | null }>();
    const steps = [...new Set(res.results.map((r) => r.at))];
    const more = steps.length > opts.limit;
    const shown = more ? res.results.filter((r) => r.at !== steps[opts.limit]) : res.results;
    const last = shown.at(-1);
    return {
      lines: shown.map((r) => (r.folder ? { kind: "folder", name: r.folder } : { kind: "file", ref: r.ref, name: r.name, sizeBytes: r.size_bytes, checksum: r.checksum, checksumKind: r.checksum_kind, modifiedAt: r.modified_at })),
      after: more && last ? (last.folder ? last.folder + TOP : last.at) : null,
    };
  }
}

export function fileIndex(env: ShardEnv, ctx: TenantContext, connectionId: string): FileIndex {
  return new FileIndex(indexDb(env, ctx.shardId), ctx, connectionId);
}

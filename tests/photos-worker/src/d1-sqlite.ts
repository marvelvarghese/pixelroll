import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import type { photosControlManifest } from "@saas/db/photos-manifest";

type MigrationManifest = typeof photosControlManifest;

// A D1Database over node:sqlite (the SQLite D1 runs), enough for the tenancy
// layer: prepare/bind/all/first/run and batch.

type Stmt = { run(...p: unknown[]): { changes: number | bigint }; all(...p: unknown[]): unknown[] };
type Db = { exec(sql: string): void; prepare(sql: string): Stmt; close(): void };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (p: string) => Db };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");

export interface SqlLog {
  sql: string;
  params: unknown[];
}

const open = new Set<Db>();
/**
 * Closes every database this test file has opened. Node does not see the memory
 * they hold, and so does not hurry to free it: a file that makes hundreds of
 * worlds closes each one's when it is done with it.
 */
export function closeDatabases(): void {
  for (const db of open) db.close();
  open.clear();
}

export function d1(manifest: MigrationManifest, log: SqlLog[] = []): D1Database {
  const db = new DatabaseSync(":memory:");
  open.add(db);
  for (const m of manifest.migrations) db.exec(readFileSync(resolve(ROOT, m.path), "utf8"));
  const prepared = (sql: string, params: unknown[] = []) => {
    const s = {
      bind: (...p: unknown[]) => {
        if (p.length > 100) throw new Error("D1_ERROR: too many SQL variables"); // D1's limit, which SQLite does not have
        if (/\b(LIKE|GLOB)\s+\?/i.test(sql) && p.some((x) => typeof x === "string" && Buffer.byteLength(x) > 50)) throw new Error("D1_ERROR: LIKE or GLOB pattern too complex");
        return prepared(sql, p);
      },
      async all<T>() {
        log.push({ sql, params });
        return { results: db.prepare(sql).all(...params) as T[], success: true, meta: { duration: 0 } };
      },
      async first<T>() {
        log.push({ sql, params });
        return ((db.prepare(sql).all(...params) as T[])[0] ?? null) as T | null;
      },
      async run() {
        log.push({ sql, params });
        // D1 returns the rows of a read, and of a write that says RETURNING.
        if (/^\s*SELECT\b|\bRETURNING\b/i.test(sql)) {
          const results = db.prepare(sql).all(...params);
          return { success: true, results, meta: { changes: results.length, duration: 0 } };
        }
        const r = db.prepare(sql).run(...params);
        return { success: true, results: [], meta: { changes: Number(r.changes), duration: 0 } };
      },
    };
    return s;
  };
  let turn = Promise.resolve();
  return {
    prepare: (sql: string) => prepared(sql),
    // One at a time, as D1 runs them: two batches at once never mix.
    async batch(stmts: { run(): Promise<unknown> }[]) {
      const before = turn;
      let done = () => {};
      turn = new Promise<void>((r) => (done = r));
      await before;
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      } finally {
        done();
      }
    },
  } as unknown as D1Database;
}

import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { contextForTenant, createTenant, eraseTenant, type ShardEnv } from "@saas/photos-db";
import { KEYED } from "../../../packages/photos-db/src/erasure";
import { d1 } from "./d1-sqlite";

// Reads the schema as the migrations make it, so that a table added later is
// here without anybody thinking of it.

const all = async <T>(db: D1Database, sql: string, ...p: unknown[]) => (await db.prepare(sql).bind(...p).all<T>()).results;
const tablesOf = async (db: D1Database) =>
  (await all<{ name: string; sql: string }>(db, "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\'"))
    // The text index is SQLite's own set of tables; its rows are looked at by themselves below.
    .filter((t) => !t.name.startsWith("photos_ai_text"));
interface Column { name: string; type: string; notnull: number; pk: number }

/** A row in every table, whatever the table's rules say: only whose it is matters. */
async function fill(db: D1Database, tenant: string, rows: number): Promise<string[]> {
  const filled: string[] = [];
  await db.prepare("PRAGMA foreign_keys = OFF").run();
  await db.prepare("PRAGMA ignore_check_constraints = ON").run();
  for (const { name } of await tablesOf(db)) {
    const cols = await all<Column>(db, `SELECT name, type, "notnull", pk FROM pragma_table_info('${name}')`);
    if (!cols.some((c) => c.name === "tenant_id")) continue;
    for (let i = 0; i < rows; i++) {
      const values = cols.map((c) => (c.name === "tenant_id" ? tenant : /INT|REAL/i.test(c.type) ? (c.pk && cols.filter((x) => x.pk).length === 1 ? null : i) : `${tenant}-${name}-${i}`));
      await db.prepare(`INSERT OR IGNORE INTO ${name} (${cols.map((c) => `"${c.name}"`).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...values).run();
    }
    filled.push(name);
  }
  await db.prepare("PRAGMA ignore_check_constraints = OFF").run();
  await db.prepare("PRAGMA foreign_keys = ON").run();
  return filled;
}
const left = async (db: D1Database, tables: string[], tenant: string) => {
  const out: Record<string, number> = {};
  for (const t of tables) { const n = (await all<{ n: number }>(db, `SELECT count(*) AS n FROM ${t} WHERE tenant_id = ?`, tenant))[0]!.n; if (n) out[t] = n; }
  return out;
};
const TEN = (n: number) => `ten_${String(n).padStart(26, "0")}`;

async function world() {
  const env = { DB_CONTROL: d1(photosControlManifest), ...Object.fromEntries([0, 1, 2, 3].map((i) => [`DB_IDX_0${i}`, d1(photosIndexManifest)])) } as unknown as ShardEnv;
  const a = await createTenant(env, { id: TEN(1), orgId: "org_a", projectId: "p", actorId: "x", now: 1 });
  const b = await createTenant(env, { id: TEN(2), orgId: "org_b", projectId: "p", actorId: "x", now: 1 });
  return { env, a, b, control: env.DB_CONTROL!, index: (n: number) => (env as unknown as Record<string, D1Database>)[`DB_IDX_0${n}`]! };
}

describe("a workspace's photos, erased", () => {
  it("nothing of it is left in any table, and nothing of another is touched", async () => {
    const w = await world();
    // Both in one shard: then only the tenant tells them apart.
    const shard = w.index(w.a.shardId);
    const [ct, it_] = [await fill(w.control, w.a.tenantId, 3), await fill(shard, w.a.tenantId, 3)];
    await fill(w.control, w.b.tenantId, 2);
    await fill(shard, w.b.tenantId, 2);
    expect(ct.length).toBeGreaterThan(35);
    expect(it_.length).toBeGreaterThan(40);

    // What was read in a photo of each, by the number of its result.
    await shard.prepare("INSERT INTO photos_ai_text (rowid, scope, body) SELECT seq, 'x', tenant_id || ' number plate' FROM photos_ai_result").run();
    const had = Object.values(await left(w.control, ct, w.a.tenantId)).concat(Object.values(await left(shard, it_, w.a.tenantId))).reduce((x, y) => x + y, 0);
    expect(had).toBeGreaterThan(2 * (ct.length + it_.length));
    const others = { ...(await left(w.control, ct, w.b.tenantId)), ...(await left(shard, it_, w.b.tenantId)) };

    expect(await eraseTenant(w.env, w.a)).toEqual({ rows: had, done: true });
    expect((await all<{ body: string }>(shard, "SELECT body FROM photos_ai_text")).map((t) => t.body.split(" ")[0])).toEqual([w.b.tenantId, w.b.tenantId]);
    expect({ ...(await left(w.control, ct, w.a.tenantId)), ...(await left(shard, it_, w.a.tenantId)) }).toEqual({});
    expect(await contextForTenant(w.env, w.a.tenantId, "x")).toBeNull();
    expect({ ...(await left(w.control, ct, w.b.tenantId)), ...(await left(shard, it_, w.b.tenantId)) }).toEqual(others);
    expect(Object.keys(others).length).toBe(ct.length + it_.length);
    expect(await contextForTenant(w.env, w.b.tenantId, "x")).not.toBeNull();
  });

  it("goes on where it was cut off, and may be asked again", async () => {
    const w = await world();
    const shard = w.index(w.a.shardId);
    const tables = await fill(shard, w.a.tenantId, 4);
    expect((await eraseTenant(w.env, w.a, 10)).done).toBe(false);
    // Still there to be found.
    expect(await contextForTenant(w.env, w.a.tenantId, "x")).not.toBeNull();
    let n = 0;
    while (!(await eraseTenant(w.env, w.a, 10)).done) n++;
    expect(n).toBeGreaterThan(3);
    expect(await left(shard, tables, w.a.tenantId)).toEqual({});
    expect(await eraseTenant(w.env, w.a)).toEqual({ rows: 0, done: true });
  });

  it("every table says whose its rows are, or is known not to", async () => {
    const w = await world();
    const without: string[] = [];
    const keyed: string[] = [];
    for (const db of [w.control, w.index(0)]) for (const t of await tablesOf(db)) {
      const cols = await all<Column>(db, `SELECT name, pk FROM pragma_table_info('${t.name}') ORDER BY pk`);
      if (!cols.some((c) => c.name === "tenant_id")) without.push(t.name);
      if (/WITHOUT ROWID/i.test(t.sql)) {
        keyed.push(t.name);
        expect({ [t.name]: KEYED[t.name] }).toEqual({ [t.name]: cols.filter((c) => c.pk > 0).map((c) => c.name) });
      }
    }
    expect(without).toEqual(["photos_tenant"]);
    // An index of another kind has no tenant to go by, and has to be thought of by hand.
    const virtual = (await Promise.all([w.control, w.index(0)].map((db) => all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL%'")))).flat().map((t) => t.name);
    expect(virtual).toEqual(["photos_ai_text"]);
    expect(keyed.sort()).toEqual(Object.keys(KEYED).sort());
  });
});

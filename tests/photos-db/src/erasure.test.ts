import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { contextForTenant, createTenant, endAgents, erasePersonRows, eraseTenant, forgetTenant, ownedLibraries, privateAssets, releaseFiles, shutTenant, type ShardEnv } from "@saas/photos-db";
import { inOrder, KEYED } from "../../../packages/photos-db/src/erasure";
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
    await forgetTenant(w.env, w.a);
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

  it("what others point at goes after them", async () => {
    const w = await world();
    for (const db of [w.control, w.index(0)]) {
      const names = (await tablesOf(db)).map((t) => t.name).filter((t) => t !== "photos_tenant");
      const order = inOrder(Object.fromEntries(names.map((n) => [n, 1])));
      for (const t of names) for (const f of await all<{ to: string }>(db, `SELECT "table" AS "to" FROM pragma_foreign_key_list('${t}')`)) if (f.to !== "photos_tenant") expect([t, f.to, order.indexOf(t) < order.indexOf(f.to)]).toEqual([t, f.to, true]);
    }
  });

  it("deleting many reads no whole table for each: neither for what points at a row, nor for whose it is", async () => {
    const w = await world();
    const scans = async (db: D1Database, sql: string) => (await all<{ detail: string }>(db, `EXPLAIN QUERY PLAN ${sql}`, "x")).some((p) => p.detail.startsWith("SCAN"));
    const slow: string[] = [];
    for (const db of [w.control, w.index(0)]) for (const t of await tablesOf(db)) {
      for (const f of await all<{ to: string; col: string }>(db, `SELECT "table" AS "to", "from" AS col FROM pragma_foreign_key_list('${t.name}')`)) if (f.to !== "photos_tenant" && (await scans(db, `SELECT 1 FROM ${t.name} WHERE ${f.col} = ?`))) slow.push(`${t.name}.${f.col}`);
      if ((await all<Column>(db, `SELECT name FROM pragma_table_info('${t.name}')`)).some((c) => c.name === "tenant_id") && (await scans(db, `SELECT 1 FROM ${t.name} WHERE tenant_id = ?`))) slow.push(t.name);
    }
    // Small ones: some rows for a workspace, an album or a server.
    expect(slow.sort()).toEqual(["immich_api_key", "immich_app_password", "immich_hostname", "immich_oauth_code", "immich_server_access", "immich_server_library", "immich_server_member", "immich_shared_link", "immich_user", "photos_album_setting", "photos_asset_edit", "photos_bucket_count", "storage_pool_member", "storage_scrub_scope"]);
  });

  it("notes of files to delete go before the photos that keep them from being followed", async () => {
    const w = await world();
    const shard = w.index(w.a.shardId);
    await fill(shard, w.a.tenantId, 3);
    await fill(w.control, w.a.tenantId, 3);
    while (Object.keys(await left(shard, ["photos_replica"], w.a.tenantId)).length) {
      const replicas = (await left(shard, ["photos_replica"], w.a.tenantId)).photos_replica!;
      if (replicas < 3) expect({ ...(await left(shard, ["photos_file_delete", "photos_trash_file"], w.a.tenantId)), ...(await left(w.control, ["storage_transfer"], w.a.tenantId)) }).toEqual({});
      await eraseTenant(w.env, w.a, 1);
    }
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

describe("what one person had in a workspace that goes on", () => {
  const [ANA, BEN] = ["usr_ana", "usr_ben"];
  const USER = /^(user_id|owner_id|sharer_id|shared_with_id|created_by|added_by|updated_by|asked_by)$/;
  /** What a column points at, by the table it is in. */
  const POINTS: Record<string, string> = { album_id: "photos_album", tag_id: "photos_tag", stack_id: "photos_stack", import_id: "photos_import", folder_id: "photos_camera_folder", link_id: "photos_shared_link" };

  /** A row of each person in every table, in one library that both are in, and Ana's own besides. */
  async function shared() {
    const w = await world();
    const shard = w.index(w.a.shardId);
    const dbs = [w.control, shard];
    for (const db of dbs) {
      await db.prepare("PRAGMA foreign_keys = OFF").run();
      await db.prepare("PRAGMA ignore_check_constraints = ON").run();
      for (const { name } of await tablesOf(db)) {
        const cols = await all<Column>(db, `SELECT name, type, "notnull", pk FROM pragma_table_info('${name}')`);
        if (!cols.some((c) => c.name === "tenant_id") || name === "photos_library" || name === "photos_library_member") continue;
        for (const u of [ANA, BEN]) {
          const values = cols.map((c) =>
            c.name === "tenant_id" ? w.a.tenantId : c.name === "library_id" ? (u === ANA && /^photos_(import|camera_folder)$/.test(name) ? "lib_ana" : "lib_ours") : USER.test(c.name) ? u : c.name === "alert_email" ? `${u}@example.com`
              : c.name === "id" ? `${name}|${u.slice(4)}` : POINTS[c.name] ? `${POINTS[c.name]}|${u.slice(4)}` : /INT|REAL/i.test(c.type) ? null : `${name}-${c.name}-${u.slice(4)}`);
          await db.prepare(`INSERT OR IGNORE INTO ${name} (${cols.map((c) => `"${c.name}"`).join(", ")}) VALUES (${cols.map((c, i) => (values[i] === null && c.notnull ? "0" : "?")).join(", ")})`).bind(...values.filter((v, i) => !(v === null && cols[i]!.notnull))).run();
        }
      }
      await db.prepare("PRAGMA ignore_check_constraints = OFF").run();
    }
    await w.control.prepare("INSERT INTO photos_library (id, tenant_id, name, created_at) VALUES ('lib_ours', ?1, 'Ours', 1), ('lib_ana', ?1, 'Ana', 1)").bind(w.a.tenantId).run();
    await w.control.prepare("INSERT INTO photos_library_member (tenant_id, library_id, user_id, role) VALUES (?1, 'lib_ours', 'usr_ana', 'owner'), (?1, 'lib_ours', 'usr_ben', 'editor'), (?1, 'lib_ours', 'usr_cy', 'viewer'), (?1, 'lib_ana', 'usr_ana', 'owner')").bind(w.a.tenantId).run();
    const cells = async (word: string) => (await Promise.all(dbs.map(async (db) => (await Promise.all((await tablesOf(db)).map(async (t) => (await all<Record<string, unknown>>(db, `SELECT * FROM ${t.name}`)).flatMap((r) => Object.entries(r).filter(([, v]) => typeof v === "string" && v.includes(word)).map(([k]) => `${t.name}.${k}`)))) ).flat()))).flat().sort();
    return { ...w, shard, cells };
  }

  it("is in no cell of any table afterwards, and the others have what they had", async () => {
    const w = await shared();
    expect(new Set((await w.cells(ANA)).map((c) => c.split(".")[0])).size).toBeGreaterThan(30);
    const bens = await w.cells(BEN);
    expect(await ownedLibraries(w.env, w.a, ANA)).toEqual(expect.arrayContaining([{ id: "lib_ours", heir: BEN }, { id: "lib_ana", heir: null }]));
    await erasePersonRows(w.env, w.a, ANA);
    expect(await w.cells(ANA)).toEqual([]);
    // Nor anything that hung on something of hers: it would have her words in it, and nobody to find it.
    // (That a file was a person's own before is remembered on purpose.)
    expect((await w.cells("|ana")).filter((c) => !c.endsWith(".id"))).toEqual(["photos_adopted_file.import_id"]);
    // Ana's photo in the library both are in is Ben's now, for he has the library.
    expect(await w.cells(BEN)).toEqual([...bens, "photos_asset.owner_id"].sort());
    expect(await all(w.control, "SELECT id FROM photos_library")).toEqual([{ id: "lib_ours" }]);
    expect(await all(w.control, "SELECT user_id, role FROM photos_library_member ORDER BY user_id")).toEqual([{ user_id: BEN, role: "owner" }, { user_id: "usr_cy", role: "viewer" }]);
    const after = await w.cells("");
    await erasePersonRows(w.env, w.a, ANA);
    expect(await w.cells("")).toEqual(after);
  });

  it("every column that looks like a person is known here", async () => {
    const w = await world();
    const looks: string[] = [];
    for (const db of [w.control, w.index(0)]) for (const t of await tablesOf(db)) for (const c of await all<Column>(db, `SELECT name FROM pragma_table_info('${t.name}')`)) if (/user|owner|_by$|sharer|shared_with|email/.test(c.name) && !USER.test(c.name)) looks.push(`${t.name}.${c.name}`);
    // The Immich tables' addresses go with their rows, and `by_user` says only that somebody did, `verified_by` what did.
    expect(looks.sort()).toEqual(["immich_app_password.email", "immich_oauth_code.email", "immich_user.email", "photos_face.by_user", "storage_connection_health.alert_email", "storage_transfer_file.verified_by"]);
  });

  it("photos that go are those nobody else could see", async () => {
    const w = await world();
    const add = (id: string, lib: string, owner: string, visibility: string) => w.index(w.a.shardId).prepare("INSERT INTO photos_asset (id, tenant_id, library_id, owner_id, visibility, checksum_sha1, kind, mime, size_bytes, original_name, taken_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'image', 'image/jpeg', 1, 'x', 1, 1, 1)").bind(id, w.a.tenantId, lib, owner, visibility, id).run();
    await w.index(w.a.shardId).prepare("PRAGMA ignore_check_constraints = ON").run();
    await add("ast_1", "lib_ana", ANA, "timeline");
    await add("ast_2", "lib_ours", ANA, "timeline");
    await add("ast_3", "lib_ours", ANA, "locked");
    await add("ast_4", "lib_ours", BEN, "locked");
    expect((await privateAssets(w.env, w.a, ANA, ["lib_ana"], 10)).sort()).toEqual(["ast_1", "ast_3"]);
  });
});

describe("the files of a workspace", () => {
  it("are noted once each, never the person's own, never another workspace's", async () => {
    const w = await world();
    const shard = w.index(w.a.shardId);
    for (const t of [w.a, w.b]) await fill(shard, t.tenantId, 3);
    await shard.prepare("DELETE FROM photos_file_delete").run();
    // One of the copies was the person's before it was a photo.
    await shard.prepare("UPDATE photos_adopted_file SET connection_id = (SELECT connection_id FROM photos_replica WHERE tenant_id = ?1 LIMIT 1), path = (SELECT path FROM photos_replica WHERE tenant_id = ?1 LIMIT 1) WHERE tenant_id = ?1 AND path LIKE '%-0'").bind(w.a.tenantId).run();
    const others = await left(shard, ["photos_replica", "photos_shard", "photos_trash_file"], w.b.tenantId);
    let n = 0;
    while (!(await releaseFiles(w.env, w.a, 5, 1)).done) if (++n > 9) throw new Error("does not end");
    const noted = await all<{ tenant_id: string; path: string }>(shard, "SELECT tenant_id, path FROM photos_file_delete");
    expect(noted.map((f) => f.path.replace(`${w.a.tenantId}-`, "")).sort()).toEqual(["photos_replica-1", "photos_replica-2", ...[0, 1, 2].map((i) => `photos_shard-${i}`), ...[0, 1, 2].map((i) => `photos_trash_file-${i}`)]);
    expect(new Set(noted.map((f) => f.tenant_id))).toEqual(new Set([w.a.tenantId]));
    expect(await left(shard, ["photos_replica", "photos_shard", "photos_trash_file"], w.b.tenantId)).toEqual(others);
    expect(await releaseFiles(w.env, w.a, 5)).toEqual({ files: 0, done: true });
  });

  it("ways in that ask nobody end, for this workspace only", async () => {
    const w = await world();
    for (const t of [w.a, w.b]) await fill(w.control, t.tenantId, 2);
    await shutTenant(w.env, w.a, 9);
    const open = ["photos_shared_link", "immich_session", "immich_app_password", "immich_api_key", "home_agent_code"];
    expect(await left(w.control, open, w.a.tenantId)).toEqual({});
    expect(Object.keys(await left(w.control, open, w.b.tenantId))).toEqual(open);
    // A home agent still has files to take away.
    expect(await all(w.control, "SELECT 1 FROM home_agent WHERE state = 'revoked'")).toEqual([]);
    await endAgents(w.env, w.a, 9);
    expect(await all(w.control, "SELECT DISTINCT tenant_id FROM home_agent WHERE state = 'revoked'")).toEqual([{ tenant_id: w.a.tenantId }]);
  });
});

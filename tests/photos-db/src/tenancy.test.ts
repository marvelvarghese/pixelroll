import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { controlScope, createTenant, indexDb, indexScope, pickShard, resolveTenant, TenancyError, type ShardEnv } from "@saas/photos-db";
import { d1, type SqlLog } from "./d1-sqlite";

const NOW = 1_797_900_000_000;
const ULID = (n: number) => `01JFQ8Y0Z2K5N7R9T1V3X5Z7${String(n).padStart(2, "0")}`;

function env(log: SqlLog[] = []): ShardEnv {
  return {
    DB_CONTROL: d1(photosControlManifest, log),
    DB_IDX_00: d1(photosIndexManifest, log),
    DB_IDX_01: d1(photosIndexManifest, log),
    DB_IDX_02: d1(photosIndexManifest, log),
    DB_IDX_03: d1(photosIndexManifest, log),
  };
}

function asset(id: string, sha: string) {
  return {
    id,
    library_id: "lib_1",
    owner_id: "usr_1",
    checksum_sha1: sha.repeat(40).slice(0, 40),
    kind: "image",
    mime: "image/jpeg",
    size_bytes: 10,
    taken_at: NOW,
    created_at: NOW,
    updated_at: NOW,
  };
}

/** Two tenants on the same shard, each with one asset. */
async function twoTenants(e = env()) {
  const a = await createTenant(e, { id: `ten_${ULID(1)}`, orgId: "org_a", projectId: "prj_a", actorId: "usr_a", now: NOW });
  // Same shard as A, to prove isolation does not rest on shards.
  await e.DB_CONTROL!.prepare("INSERT INTO photos_tenant (id, org_id, project_id, shard_id, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(`ten_${ULID(2)}`, "org_b", "prj_b", a.shardId, NOW)
    .run();
  const b = (await resolveTenant(e, "org_b", "usr_b"))!;
  await indexScope(e, a).insert("photos_asset", asset("ast_a1", "a"));
  await indexScope(e, b).insert("photos_asset", asset("ast_b1", "b"));
  return { e, a, b };
}

describe("tenancy: cross-tenant reads fail", () => {
  it("a tenant reads only its own rows, even on a shared shard", async () => {
    const { e, a, b } = await twoTenants();
    expect(a.shardId).toBe(b.shardId);
    expect((await indexScope(e, a).select("photos_asset")).map((r) => r.id)).toEqual(["ast_a1"]);
    expect((await indexScope(e, b).select("photos_asset")).map((r) => r.id)).toEqual(["ast_b1"]);
  });

  it("DELIBERATE cross-tenant read: asking for another tenant's asset by id returns nothing", async () => {
    const { e, a } = await twoTenants();
    expect(await indexScope(e, a).first("photos_asset", { id: "ast_b1" })).toBeNull();
    expect(await indexScope(e, a).count("photos_asset", { id: "ast_b1" })).toBe(0);
  });

  it("refuses a caller-supplied tenant_id in a filter, an insert or a patch", async () => {
    const { e, a, b } = await twoTenants();
    await expect(indexScope(e, a).select("photos_asset", { tenant_id: b.tenantId })).rejects.toThrow(TenancyError);
    await expect(indexScope(e, a).insert("photos_asset", { ...asset("ast_x", "c"), tenant_id: b.tenantId })).rejects.toThrow(TenancyError);
    await expect(indexScope(e, a).update("photos_asset", { id: "ast_a1" }, { tenant_id: b.tenantId })).rejects.toThrow(TenancyError);
  });

  it("an update or delete aimed at another tenant's row changes nothing", async () => {
    const { e, a, b } = await twoTenants();
    expect(await indexScope(e, a).update("photos_asset", { id: "ast_b1" }, { favourite: 1 })).toBe(0);
    expect(await indexScope(e, a).delete("photos_asset", { id: "ast_b1" })).toBe(0);
    expect(await indexScope(e, b).first("photos_asset", { id: "ast_b1" }, { columns: ["favourite"] })).toEqual({ favourite: 0 });
  });

  it("an upsert or a recount cannot reach another tenant's row", async () => {
    const { e, a, b } = await twoTenants();
    const media = (still: string) => ({ asset_id: "ast_b1", library_id: "lib_1", still });
    await indexScope(e, b).atomically([indexScope(e, b).upsertStatement("photos_asset_media", ["asset_id"], media("ready")), indexScope(e, b).bucketRecount("lib_1", "2026-12")]);
    await indexScope(e, a).atomically([indexScope(e, a).upsertStatement("photos_asset_media", ["asset_id"], media("icon"))]);
    expect(await indexScope(e, b).first("photos_asset_media", { asset_id: "ast_b1" })).toMatchObject({ still: "ready", tenant_id: b.tenantId });
    await indexScope(e, b).atomically([indexScope(e, b).upsertStatement("photos_asset_media", ["asset_id"], media("icon"))]);
    expect(await indexScope(e, b).first("photos_asset_media", { asset_id: "ast_b1" })).toMatchObject({ still: "icon" });
    expect(() => indexScope(e, a).upsertStatement("photos_asset_media", ["asset_id"], { ...media("icon"), tenant_id: b.tenantId })).toThrow(TenancyError);
  });

  it("takes any number of values in one filter, and pages by more than one column", async () => {
    const { e, a } = await twoTenants();
    const s = indexScope(e, a);
    const ids = Array.from({ length: 300 }, (_, i) => `ast_n${String(i).padStart(3, "0")}`);
    for (const [i, id] of ids.entries()) await s.insert("photos_asset", asset(id, String(i).padStart(4, "0")));
    expect(await s.count("photos_asset", { id: { in: ids } })).toBe(300); // D1 takes 100 variables; d1-sqlite holds us to it
    expect(await s.count("photos_asset", { id: { in: [] } })).toBe(0);
    const next = await s.select<{ id: string }>("photos_asset", { id: { in: ids } }, { orderBy: [["taken_at", "desc"], ["id", "desc"]], limit: 2, past: { columns: ["taken_at", "id"], values: [NOW, "ast_n100"], going: "down" } });
    expect(next.map((r) => r.id)).toEqual(["ast_n099", "ast_n098"]);
    await expect(s.select("photos_asset", {}, { past: { columns: ["1) OR (1"], values: [1], going: "up" } })).rejects.toThrow(TenancyError);
  });

  it("every statement it sends binds the context's tenant", async () => {
    const log: SqlLog[] = [];
    const { e, a } = await twoTenants(env(log));
    log.length = 0;
    const s = indexScope(e, a);
    await s.select("photos_asset", { kind: "image" });
    await s.count("photos_asset");
    await s.update("photos_asset", { id: "ast_a1" }, { favourite: 1 });
    await s.delete("photos_asset", { id: "nope" });
    for (const q of log) {
      expect(q.sql).toMatch(/tenant_id = \?/);
      expect(q.params).toContain(a.tenantId);
    }
  });

  it("control-shard tables are scoped the same way", async () => {
    const { e, a, b } = await twoTenants();
    const row = { provider: "google-drive", integration_ref: "int_1", label: "Drive", created_at: NOW, updated_at: NOW };
    await controlScope(e, a).insert("storage_connection", { id: "con_a", ...row });
    await controlScope(e, b).insert("storage_connection", { id: "con_b", ...row });
    expect((await controlScope(e, a).select("storage_connection")).map((r) => r.id)).toEqual(["con_a"]);
  });
});

describe("tenancy: no caller string reaches SQL as an identifier", () => {
  it("refuses unknown tables, columns and order-by columns", async () => {
    const { e, a } = await twoTenants();
    const s = indexScope(e, a);
    await expect(s.select("photos_asset", { "id = id OR 1": 1 })).rejects.toThrow(/unknown column/);
    await expect(s.select("photos_asset", {}, { columns: ["id; DROP TABLE photos_asset"] })).rejects.toThrow(/unknown column/);
    await expect(s.select("photos_asset", {}, { orderBy: [["taken_at DESC, (SELECT 1)", "asc"]] })).rejects.toThrow(/unknown column/);
    await expect(s.select("photos_tenant" as never)).rejects.toThrow(TenancyError);
    await expect(controlScope(e, a).select("photos_asset" as never)).rejects.toThrow(/not in this shard/);
  });

  it("bounds limits", async () => {
    const { e, a } = await twoTenants();
    await expect(indexScope(e, a).select("photos_asset", {}, { limit: 5000 })).rejects.toThrow(/limit/);
  });

  it("supports the operators the timeline needs", async () => {
    const { e, a } = await twoTenants();
    const s = indexScope(e, a);
    await s.insert("photos_asset", { ...asset("ast_a2", "d"), taken_at: NOW - 1000, trashed_at: NOW });
    const live = await s.select("photos_asset", { trashed_at: null, taken_at: { lte: NOW } }, { orderBy: [["taken_at", "desc"]] });
    expect(live.map((r) => r.id)).toEqual(["ast_a1"]);
    expect((await s.select("photos_asset", { id: { in: ["ast_a1", "ast_a2", "ast_b1"] } })).length).toBe(2);
    expect(await s.select("photos_asset", { id: { in: [] } })).toEqual([]);
    expect((await s.select("photos_asset", { trashed_at: { not: null } })).map((r) => r.id)).toEqual(["ast_a2"]);
  });
});

describe("writes that depend on other rows", () => {
  const repair = (id: string, risk = 1) => ({ asset_id: id, library_id: "lib_1", risk, reason: "check", updated_at: NOW });

  it("insertWhen looks only at the tenant's own rows, and decides in one statement", async () => {
    const { e, a, b } = await twoTenants();
    const [s, t] = [indexScope(e, a), indexScope(e, b)];
    const put = async (scope: typeof s, id: string, when: Parameters<typeof s.insertWhenStatement>[2]) => (await scope.atomically([scope.insertWhenStatement("photos_repair", repair(id), when)]))[0];
    expect(await put(s, "ast_b1", { exists: [["photos_asset", { id: "ast_b1" }]] })).toBe(0);
    expect(await put(s, "ast_a1", { exists: [["photos_asset", { id: "ast_a1" }]], absent: [["photos_repair", { asset_id: "ast_a1" }]] })).toBe(1);
    expect(await put(s, "ast_a1", { absent: [["photos_repair", { asset_id: "ast_a1" }]] })).toBe(0);
    expect(await t.count("photos_repair")).toBe(0);
    expect(() => s.insertWhenStatement("photos_repair", repair("x"), {})).toThrow(/condition/);
    expect(() => s.insertWhenStatement("photos_repair", { ...repair("x"), tenant_id: b.tenantId }, { exists: [["photos_asset", {}]] })).toThrow(/tenant_id/);
  });

  it("upsertMany changes what is there, and never another tenant's row", async () => {
    const { e, a, b } = await twoTenants();
    const [s, t] = [indexScope(e, a), indexScope(e, b)];
    await s.atomically([s.upsertManyStatement("photos_repair", ["asset_id"], [repair("ast_1"), repair("ast_2")])]);
    await s.atomically([s.upsertManyStatement("photos_repair", ["asset_id"], [repair("ast_2", 9), repair("ast_3", 9)])]);
    await t.atomically([t.upsertManyStatement("photos_repair", ["asset_id"], [repair("ast_1", 5)])]);
    expect((await s.select("photos_repair", {}, { columns: ["asset_id", "risk"], orderBy: [["asset_id", "asc"]] })).map((r) => [r.asset_id, r.risk])).toEqual([["ast_1", 1], ["ast_2", 9], ["ast_3", 9]]);
    expect(() => s.upsertManyStatement("photos_repair", ["asset_id"], [])).toThrow();
  });
});

describe("tenant resolution and shards", () => {
  it("resolves a tenant from org and project, and nothing for an unknown org", async () => {
    const { e, a } = await twoTenants();
    expect((await resolveTenant(e, "org_a", "usr_a", "prj_a"))?.tenantId).toBe(a.tenantId);
    expect(await resolveTenant(e, "org_x", "usr_a")).toBeNull();
  });

  it("spreads new tenants over the four shards", async () => {
    const e = env();
    const shards: number[] = [];
    for (let i = 0; i < 8; i++) {
      shards.push((await createTenant(e, { id: `ten_${ULID(10 + i)}`, orgId: `org_${i}`, projectId: "p", actorId: "u", now: NOW })).shardId);
    }
    expect([...shards].sort()).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(await pickShard(e)).toBe(0);
  });

  it("refuses an unbound or out-of-range shard and a malformed tenant id", async () => {
    expect(() => indexDb({}, 0)).toThrow(/not bound/);
    expect(() => indexDb(env(), 7)).toThrow(/no index shard/);
    await expect(createTenant(env(), { id: "ten_x", orgId: "o", projectId: "p", actorId: "u", now: NOW })).rejects.toThrow(/ULID/);
  });
});

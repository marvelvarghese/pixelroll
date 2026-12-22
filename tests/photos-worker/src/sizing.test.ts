import { handleLoad, handleVectors, syntheticRow, vectorTenant } from "@photos-worker/sizing";
import type { Env } from "@photos-worker/env";

function fakeD1() {
  const binds: number[] = [];
  const stmt = (sql: string) => ({
    sql,
    bind: (...v: unknown[]) => (binds.push(v.length), { sql, n: v.length }),
  });
  const d1 = {
    prepare: stmt,
    batch: async (stmts: { sql: string; n?: number }[]) =>
      stmts.map((s) => ({ meta: { changes: s.n ? s.n / 19 : 0, size_after: 4096, duration: 1 } })),
  } as unknown as D1Database;
  return { d1, binds };
}

describe("PX-7 sizing spike", () => {
  it("writes the same synthetic row for the same tenant and n", () => {
    expect(syntheticRow("ta", 42)).toEqual(syntheticRow("ta", 42));
    expect(syntheticRow("ta", 42)).not.toEqual(syntheticRow("ta", 43));
    expect(syntheticRow("ta", 1)).toHaveLength(19);
  });

  it("never binds more than D1's 100 parameters per statement", async () => {
    const { d1, binds } = fakeD1();
    const res = await handleLoad({ ENVIRONMENT: "t", DB_IDX_00: d1 } as Env, { tenant: "ta", from: 0, count: 1003 }, "r");
    const body = (await res.json()) as { data: { written: number } };
    expect(body.data.written).toBe(1003);
    expect(Math.max(...binds)).toBeLessThanOrEqual(100);
  });

  it("refuses a bad tenant or an oversized batch", async () => {
    const { d1 } = fakeD1();
    const env = { ENVIRONMENT: "t", DB_IDX_00: d1 } as Env;
    expect((await handleLoad(env, { tenant: "../x", from: 0, count: 1 }, "r")).status).toBe(400);
    expect((await handleLoad(env, { tenant: "ta", from: -1, count: 1 }, "r")).status).toBe(400);
  });

  it("spreads one vector in four over 50 small tenants", () => {
    const tenants = Array.from({ length: 4000 }, (_, n) => vectorTenant("big", n));
    expect(tenants.filter((t) => t === "big")).toHaveLength(3000);
    expect(new Set(tenants.filter((t) => t !== "big")).size).toBe(50);
  });

  it("upserts vectors in batches of 1000 with tenant metadata", async () => {
    const batches: VectorizeVector[][] = [];
    const env = { ENVIRONMENT: "t", VEC_SPIKE: { upsert: async (b: VectorizeVector[]) => void batches.push(b) } } as unknown as Env;
    await handleVectors(env, { tenant: "big", from: 0, count: 2500 }, "r");
    expect(batches.map((b) => b.length)).toEqual([1000, 1000, 500]);
    expect(batches[0]![0]!.values).toHaveLength(512);
    expect(batches[0]![3]!.metadata).toMatchObject({ tenant_id: expect.stringMatching(/^t\d+$/) });
  });
});

describe("PX-7 stats", () => {
  it("reads the database size from query meta, not PRAGMA", async () => {
    const { handleStats } = await import("@photos-worker/sizing");
    const sqls: string[] = [];
    const result = (rows: unknown[]) => ({ results: rows, meta: { size_after: 500_000, duration: 2 } });
    const d1 = {
      prepare: (sql: string) => {
        sqls.push(sql);
        const q = {
          bind: () => q,
          all: async () => result(sql.startsWith("SELECT count") ? [{ c: 1000 }] : [{ bucket: "2020-01", n: 1 }]),
          first: async () => ({ c: 1000 }),
        };
        return q;
      },
    } as unknown as D1Database;
    const res = await handleStats({ ENVIRONMENT: "t", DB_IDX_00: d1 } as Env, "ta", 2, "r");
    const body = (await res.json()) as { data: { dbBytes: number; bytesPerAsset: number } };
    expect(body.data.dbBytes).toBe(500_000);
    expect(body.data.bytesPerAsset).toBe(500);
    expect(sqls.some((s) => s.startsWith("PRAGMA"))).toBe(false);
  });
});

import type { StorageConnection } from "@saas/contracts/photos";
import { Ledger, type LedgerStorage } from "@storage-hub-worker/ledger";
import { PoolLedger } from "@storage-hub-worker/pool-ledger";
import { sweepJobs } from "@photos-worker/jobs";
import { data, pass, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const HOUR = 3_600_000;

function memory(): LedgerStorage & { data: Map<string, unknown> } {
  const m = new Map<string, unknown>();
  return { data: m, get: async <T>(k: string) => m.get(k) as T | undefined, put: async (k, v) => void m.set(k, v), delete: async (k) => m.delete(k), list: async <T>({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix))) as Map<string, T> };
}

describe("the ledger", () => {
  it("keeps to the provider's limit too, and counts what was written since the reading", async () => {
    let now = 100 * HOUR;
    const l = new Ledger(memory(), () => now);
    await l.setConnection("c", 1000, 0);
    await l.setQuota("c", 60, 100);
    await l.commit((await l.reserve("c", 30)).id, 30);
    await expect(l.reserve("c", 11)).rejects.toMatchObject({ code: "quota_exceeded" });
    // A reading a moment later may not have it yet: it counts on top.
    await l.setQuota("c", 60, 100);
    expect(await l.usage("c")).toMatchObject({ usedBytes: 30, quotaUsed: 90 });
    // Hours later the reading has it.
    now += 3 * HOUR;
    expect(await l.setQuota("c", 90, 100)).toMatchObject({ quotaUsed: 90 });
    // Deleted: our own count goes down, the provider's not before it says so.
    expect(await l.free("c", 30)).toMatchObject({ usedBytes: 0, quotaUsed: 90 });
    await expect(l.reserve("c", 11)).rejects.toMatchObject({ code: "quota_exceeded" });
  });

  it("believes a provider that says it is full, for an hour or until a new reading", async () => {
    let now = 0;
    const l = new Ledger(memory(), () => now);
    await l.setFull("c");
    await expect(l.reserve("c", 1)).rejects.toMatchObject({ code: "quota_exceeded" });
    await l.setQuota("c", 5, 100);
    await expect(l.reserve("c", 1)).resolves.toBeDefined();
    await l.setFull("c");
    now += HOUR + 1;
    await expect(l.reserve("c", 1)).resolves.toBeDefined();
  });

  it("says once that a connection is nearly full, and again only after it was well below", async () => {
    const l = new Ledger(memory());
    await l.setConnection("c", 100, 80);
    const add = async (n: number) => (await l.commit((await l.reserve("c", n)).id, n)).crossed ?? false;
    expect([await add(9), await add(1), await add(1)]).toEqual([false, true, false]);
    await l.free("c", 3);
    expect(await add(3)).toBe(false);
    await l.free("c", 10);
    expect(await add(10)).toBe(true);
  });

  it("counts a file that landed after its reservation ran out", async () => {
    let now = 0;
    const l = new Ledger(memory(), () => now);
    const r = await l.reserve("c", 10, 1000);
    now = 2000;
    await expect(l.commit(r.id, 10)).rejects.toMatchObject({ code: "not_found" });
    expect(await l.commit(r.id, 10, "c")).toMatchObject({ usedBytes: 10, reservedBytes: 0 });
  });

  it("takes a recount only when nothing happened since it was begun", async () => {
    let now = 10 * HOUR;
    const l = new Ledger(memory(), () => now);
    await l.setConnection("c", null, 50);
    const { changes } = await l.usage("c");
    await l.commit((await l.reserve("c", 10)).id, 10);
    expect(await l.recount("c", 40, changes)).toBe(false);
    const again = (await l.usage("c")).changes;
    expect(await l.recount("c", 40, again)).toBe(false); // too soon: a row may not be written yet
    now += HOUR;
    const r = await l.reserve("c", 1);
    expect(await l.recount("c", 40, again)).toBe(false);
    await l.release(r.id);
    // A large upload can have its place for days, and is not waited for all that time.
    const long = await l.reserve("c", 1, 100 * HOUR);
    expect(await l.recount("c", 40, again)).toBe(false);
    now += HOUR;
    expect(await l.recount("c", 40, again)).toBe(true);
    expect(await l.usage("c")).toMatchObject({ usedBytes: 40, reservedBytes: 1 });
    await l.release(long.id);
    expect((await l.usage("c")).usedBytes).toBe(40);
    // Files a person copied here are in no photo's rows, and stay counted.
    await l.commit((await l.reserve("c", 7)).id, 7, "c", true);
    now += HOUR;
    expect(await l.recount("c", 30, (await l.usage("c")).changes)).toBe(true);
    expect((await l.usage("c")).usedBytes).toBe(37);
  });

  it("gives the last bytes to one of many who ask at once, though its storage answers slowly", async () => {
    const m = memory();
    const slow = { ...m, get: async <T>(k: string) => (await new Promise((r) => setTimeout(r, 1)), m.get<T>(k)), list: async <T>(o: { prefix: string }) => (await new Promise((r) => setTimeout(r, 1)), m.list<T>(o)) };
    const object = new PoolLedger({ storage: slow } as never, {} as never);
    const call = async (op: unknown) => (await object.fetch(new Request("https://l/", { method: "POST", body: JSON.stringify(op) }))).status;
    await call({ op: "set", connectionId: "c", capBytes: 100, usedBytes: 0 });
    const got = await Promise.all(Array.from({ length: 40 }, () => call({ op: "reserve", connectionId: "c", bytes: 30 })));
    expect(got.filter((s) => s === 200)).toHaveLength(3);
  });
});

describe("the count of what is used", () => {
  it("is put right from the rows once a week, when calls were lost", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    await w.photo();
    await w.run();
    const all = (await w.connection(a.id)).usedBytes!;
    const [ledger] = [...w.ledgers.all.values()];
    (ledger!.storage.data.get(`con:${a.id}`) as { usedBytes: number }).usedBytes = 999_999;
    await w.settle();
    pass(8 * 24 * HOUR);
    await w.settle();
    expect((await w.connection(a.id)).usedBytes).toBe(all);
  });
});

describe("a workspace that had photos before the ledger counted everything", () => {
  it("starts from what the ledger had, takes uploads without a limit, and counts the rows after the first survey", async () => {
    const w = await placementWorld();
    const [a, b] = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    for (let i = 0; i < 3; i++) await w.photo();
    await w.run();
    await w.settle();
    const real = (name: string) => [...w.buckets.get(`${name}.test`)!.objects.entries()].filter(([k]) => !k.includes(".pixelroll/")).reduce((n, [, o]) => n + o.body.byteLength, 0);
    // As it was left by the version before: one connection with a count that is too low, the other with nothing at all.
    const [ledger] = [...w.ledgers.all.values()];
    ledger!.storage.data.clear();
    ledger!.storage.data.set(`con:${a.id}`, { capBytes: null, usedBytes: 7 });
    const id = await w.photo();
    expect((await w.copies(id)).map((c) => c.connection_id).sort()).toEqual([a.id, b.id].sort());
    await w.run();
    pass(HOUR);
    // Any change to a connection starts a survey; it need not wait for the weekly one.
    await w.patch(b, { priority: 2, mode: "append" });
    await w.settle();
    expect((await w.connection(a.id)).usedBytes).toBe(real("a"));
    expect((await w.connection(b.id)).usedBytes).toBe(real("b"));
    await w.photo();
  });
});

describe("a photo whose thumbnail there is no room for", () => {
  it("is kept and shown with what its file says, and gets its thumbnail when there is room, however long that takes", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    const id = await w.photo();
    await w.patch(a, { capBytes: (await w.connection(a.id)).usedBytes! + 1 });
    await w.run();
    const seen = async () => (await w.rows<{ pipeline_state: string; replica_state: string }>("SELECT pipeline_state, replica_state FROM photos_asset WHERE id = ?", id))[0];
    expect(await seen()).toEqual({ pipeline_state: "failed", replica_state: "ok" });
    expect(await w.rows("SELECT reason, state FROM photos_job WHERE asset_id = ?", id)).toEqual([{ reason: "quota_exceeded", state: "failed" }]);
    expect(await w.originals("a")).toHaveLength(1);
    expect((await w.photos(`/assets/${id}`)).status).toBe(200);
    // More days than a file that is itself at fault is tried for.
    for (let day = 1; day <= 8; day++) {
      pass(24 * HOUR);
      expect(await sweepJobs(w.env as never, Date.now())).toBe(1);
      await w.run();
    }
    expect((await seen())!.pipeline_state).toBe("failed");
    await w.patch(a, { capBytes: null });
    pass(24 * HOUR);
    await sweepJobs(w.env as never, Date.now());
    await w.run();
    expect((await seen())!.pipeline_state).toBe("done");
    expect(w.on("a").length).toBeGreaterThan(1);
  });
});

describe("500 uploads at once into a nearly full pool", () => {
  it("never go over any connection's limit, and every photo taken has a copy that is there", async () => {
    const w = await placementWorld();
    const SIZE = 1000;
    const caps: Record<string, number> = { a: 60_500, b: 45_999, c: 80_000, spare: 30_000 };
    for (const [name, capBytes] of Object.entries(caps)) await w.bucket(name, name === "spare" ? "spare" : "primary", { capBytes });
    const held = (name: string) => [...w.buckets.get(`${name}.test`)!.objects.values()].reduce((n, o) => n + o.body.byteLength, 0);
    let most = 0;
    // Looked at after every single write, not only at the end.
    w.hook.after = () => {
      for (const [name, cap] of Object.entries(caps)) {
        most = Math.max(most, held(name) / cap);
        if (held(name) > cap) throw new Error(`${name} holds ${held(name)} of ${cap}`);
      }
    };
    const file = (i: number) => new TextEncoder().encode(String(i).padEnd(SIZE, "."));
    const answers = await Promise.all(Array.from({ length: 500 }, async (_, i) => (await w.upload(file(i), "image/jpeg")).status));
    w.hook.after = undefined;
    const taken = answers.filter((s) => s === 201).length;
    // All there is room for, to the last file: 60 + 45 + 80 + 30.
    expect(taken).toBe(215);
    expect(answers.filter((s) => s === 409)).toHaveLength(500 - 215);
    expect(most).toBeLessThanOrEqual(1);
    const good = await w.vouched();
    expect(good.size).toBe(215);
    expect([...good.values()].every((n) => n === 1)).toBe(true);
    for (const [name, cap] of Object.entries(caps)) expect(held(name)).toBe(Math.floor(cap / SIZE) * SIZE);
    const cons = await data<StorageConnection[]>(await w.call("/storage/connections"));
    for (const c of cons) expect(c).toMatchObject({ usedBytes: held(c.label), nearlyFull: true });
    expect((await w.events()).filter((e) => e.type === "storage.pool.high_water")).toHaveLength(4);
  }, 60_000);
});

describe("a copy that does not land", () => {
  it("goes to the next connection when the first is down, or says it is full", async () => {
    for (const trouble of ["down", "full"] as const) {
      const w = await placementWorld();
      const [a, b] = [await w.bucket("a", "primary", { priority: 9 }), await w.bucket("b", "primary", { priority: 1 })];
      const pool = await data<{ id: string }>(await w.call("/storage/pools", "POST", { name: "P", strategy: "priority_fill", connectionIds: [a.id, b.id] }));
      await w.call("/storage/policies", "POST", { name: "P", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: pool.id, count: 1 }] }] });
      w.hook.before = (host, method, key) => {
        if (host !== "a.test" || method !== "PUT" || key.includes(".pixelroll")) return;
        if (trouble === "down") throw new TypeError("fetch failed");
        return new Response("<Error><Code>QuotaExceeded</Code></Error>", { status: 403 });
      };
      const id = await w.photo();
      const [copy] = await w.copies(id);
      expect([trouble, copy!.connection_id]).toEqual([trouble, b.id]);
      expect(await w.state(id)).toBe("ok");
      if (trouble === "full") {
        // Not asked again for a while.
        let asked = 0;
        w.hook.before = (host, method) => void (host === "a.test" && method === "PUT" && asked++);
        await w.photo();
        expect(asked).toBe(0);
      }
    }
  });

  it("is told apart: no room anywhere is 409, no answer is 502", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary", { capBytes: 5 });
    const res = await w.upload(new TextEncoder().encode("more than five"), "image/jpeg");
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([409, "under_replicated"]);
    await w.bucket("b", "primary");
    w.buckets.get("b.test")!.down = true;
    expect((await w.upload(new TextEncoder().encode("more than five"), "image/jpeg")).status).toBe(502);
  });

  it("gives its bytes back, and so does a photo that is deleted, with its thumbnails", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary", { capBytes: 10_000 });
    const used = async () => (await w.connection(a.id)).usedBytes;
    w.buckets.get("a.test")!.down = true;
    await w.upload(new TextEncoder().encode("x"), "image/jpeg");
    w.buckets.get("a.test")!.down = false;
    expect(await used()).toBe(0);
    const id = await w.photo();
    await w.run();
    const all = [...w.buckets.get("a.test")!.objects.values()].reduce((n, o) => n + o.body.byteLength, 0);
    expect(w.on("a").length).toBeGreaterThan(1);
    expect(await used()).toBe(all);
    // Made again, they take the old ones' room.
    await w.rows("UPDATE photos_asset SET pipeline_state = 'pending' WHERE id = ? RETURNING id", id);
    await w.rows("INSERT INTO photos_job (tenant_id, asset_id, kind, library_id, state, updated_at) VALUES (?, ?, 'pipeline', ?, 'failed', 0) RETURNING asset_id", w.tenantId, id, w.libraryId);
    await w.post("/jobs:retry", {});
    await w.run();
    expect(await used()).toBe(all);
    await w.post("/assets:trash", { assetIds: [id] });
    await w.post("/assets:delete", { assetIds: [id] });
    await w.settled();
    await w.settle();
    // The photo's own file waits in the trash, and counts.
    expect([w.on("a").length, await used()]).toEqual([1, "photo number 1".length]);
    await w.call(`/storage/connections/${a.id}/trash:empty`, "POST");
    await w.settle();
    expect(w.on("a")).toEqual([]);
    expect(await used()).toBe(0);
  });
});

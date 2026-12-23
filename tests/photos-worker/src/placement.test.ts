import { canTake, place, rank, replicaState, roleGroups, type PlacementConnection } from "@storage-hub-worker/placement";
import { Ledger, LedgerError, type LedgerStorage } from "@storage-hub-worker/ledger";

const GB = 1024 ** 3;

function conn(id: string, over: Partial<PlacementConnection> = {}): PlacementConnection {
  return {
    id,
    role: "primary",
    state: "active",
    mode: "rw",
    breaker: "closed",
    priority: 5,
    capBytes: null,
    usedBytes: 0,
    failureDomain: { provider: id.split("-")[0]! },
    ...over,
  };
}

describe("placement: roles make the default rule", () => {
  it("one primary keeps one copy", () => {
    const p = place("ast_1", 10, [conn("r2-a")]);
    expect(p).toEqual({ targets: ["r2-a"], wanted: 1, spilled: 0, underReplicated: false });
  });

  it("owes no copy to a connection that is being drained", () => {
    const p = place("ast_1", 10, [conn("r2-a"), conn("google-a", { role: "backup", state: "draining" })]);
    expect(p).toEqual({ targets: ["r2-a"], wanted: 1, spilled: 0, underReplicated: false });
  });

  it("adding a backup makes it two, spread across providers", () => {
    const p = place("ast_1", 10, [conn("r2-a"), conn("google-a", { role: "backup" })]);
    expect(p.targets).toEqual(["r2-a", "google-a"]);
    expect(p.wanted).toBe(2);
  });

  it("each backup adds one guaranteed copy; spares add none", () => {
    const cs = [conn("r2-a"), conn("google-a", { role: "backup" }), conn("dropbox-a", { role: "backup" }), conn("webdav-a", { role: "spare" })];
    expect(roleGroups(cs)).toEqual([{ from: ["r2-a"], count: 1 }, { from: ["google-a", "dropbox-a"], count: 2 }]);
    expect(place("ast_1", 10, cs).targets.sort()).toEqual(["dropbox-a", "google-a", "r2-a"]);
  });

  it("never asks for fewer than one copy", () => {
    expect(place("ast_1", 10, []).wanted).toBe(1);
    expect(place("ast_1", 10, []).underReplicated).toBe(true);
  });
});

describe("placement: rendezvous", () => {
  const pool = Array.from({ length: 5 }, (_, i) => conn(`r2-${i}`, { failureDomain: { provider: "r2" } }));

  it("gives each asset a stable order", () => {
    expect(rank("ast_42", pool).map((c) => c.id)).toEqual(rank("ast_42", [...pool].reverse()).map((c) => c.id));
  });

  it("spreads assets roughly evenly across equal connections", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 5000; i++) {
      const t = rank(`ast_${i}`, pool)[0]!.id;
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    for (const n of counts.values()) expect(n).toBeGreaterThan(800);
  });

  it("moves only the removed connection's share when one leaves", () => {
    let moved = 0;
    for (let i = 0; i < 2000; i++) {
      const before = rank(`ast_${i}`, pool)[0]!.id;
      const after = rank(`ast_${i}`, pool.filter((c) => c.id !== "r2-2"))[0]!.id;
      if (before !== after) {
        expect(before).toBe("r2-2");
        moved++;
      }
    }
    expect(moved).toBeGreaterThan(250);
    expect(moved).toBeLessThan(550);
  });

  it("favours higher priority", () => {
    const hi = conn("r2-hi", { priority: 9 });
    const lo = conn("r2-lo", { priority: 1 });
    let hiWins = 0;
    for (let i = 0; i < 2000; i++) if (rank(`ast_${i}`, [hi, lo])[0]!.id === "r2-hi") hiWins++;
    expect(hiWins).toBeGreaterThan(1600);
  });
});

describe("placement: capacity, spill and under-replication", () => {
  it("skips a full, tripped, paused or read-only connection", () => {
    expect(canTake(conn("a", { capBytes: GB, usedBytes: GB - 5 }), 10)).toBe(false);
    expect(canTake(conn("a", { breaker: "open" }), 10)).toBe(false);
    expect(canTake(conn("a", { state: "paused" }), 10)).toBe(false);
    expect(canTake(conn("a", { mode: "ro" }), 10)).toBe(false);
    expect(canTake(conn("a", { breaker: "half_open" }), 10)).toBe(true);
  });

  it("spills to a spare when the primaries are full", () => {
    const p = place("ast_1", 10, [conn("r2-a", { capBytes: 5 }), conn("webdav-a", { role: "spare" })]);
    expect(p).toMatchObject({ targets: ["webdav-a"], spilled: 1, underReplicated: false });
  });

  it("reports under-replication when nothing can take the copy", () => {
    const p = place("ast_1", 10, [conn("r2-a"), conn("google-a", { role: "backup", breaker: "open" })]);
    expect(p).toMatchObject({ targets: ["r2-a"], wanted: 2, underReplicated: true });
  });

  it("prefers a fresh failure domain, but uses a shared one over none", () => {
    const cs = [conn("google-a"), conn("google-b", { role: "backup" })];
    expect(place("ast_1", 10, cs).targets).toEqual(["google-a", "google-b"]);
    const mixed = [conn("google-a"), conn("google-b", { role: "backup" }), conn("r2-a", { role: "backup" })];
    const t = place("ast_1", 10, mixed, [{ from: ["google-a"], count: 1 }, { from: ["google-b", "r2-a"], count: 1 }]).targets;
    expect(t).toEqual(["google-a", "r2-a"]);
  });

  it("names the replica state from verified copies", () => {
    expect([replicaState(2, 2), replicaState(1, 2), replicaState(2, 3), replicaState(0, 2)]).toEqual(["ok", "last_copy", "under", "lost"]);
  });
});

function memStorage(): LedgerStorage {
  const m = new Map<string, unknown>();
  return {
    get: async <T>(k: string) => m.get(k) as T | undefined,
    put: async (k, v) => void m.set(k, v),
    delete: async (k) => m.delete(k),
    list: async <T>({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
}

describe("PoolLedger", () => {
  it("never lets two reservations share the last free bytes", async () => {
    const l = new Ledger(memStorage());
    await l.setConnection("con_a", 100, 60);
    await l.reserve("con_a", 30);
    await expect(l.reserve("con_a", 20)).rejects.toMatchObject({ code: "quota_exceeded" });
    expect((await l.usage("con_a")).reservedBytes).toBe(30);
  });

  it("commit moves reserved bytes to used; release frees them", async () => {
    const l = new Ledger(memStorage());
    await l.setConnection("con_a", 100, 0);
    const r1 = await l.reserve("con_a", 40);
    const r2 = await l.reserve("con_a", 40);
    expect(await l.commit(r1.id, 35)).toMatchObject({ usedBytes: 35, reservedBytes: 40 });
    expect(await l.release(r2.id)).toBe(true);
    expect(await l.usage("con_a")).toMatchObject({ usedBytes: 35, reservedBytes: 0 });
    await expect(l.commit(r1.id)).rejects.toBeInstanceOf(LedgerError);
  });

  it("lets an abandoned reservation expire", async () => {
    let now = 1000;
    const l = new Ledger(memStorage(), () => now);
    await l.setConnection("con_a", 100, 0);
    await l.reserve("con_a", 100, 60_000);
    await expect(l.reserve("con_a", 1)).rejects.toMatchObject({ code: "quota_exceeded" });
    now += 60_001;
    await expect(l.reserve("con_a", 100)).resolves.toMatchObject({ bytes: 100 });
  });

  it("has no cap when the connection has none", async () => {
    const l = new Ledger(memStorage());
    await expect(l.reserve("con_unset", 10 * GB)).resolves.toBeDefined();
  });

  it("refuses nonsense", async () => {
    const l = new Ledger(memStorage());
    await expect(l.reserve("con_a", 0)).rejects.toMatchObject({ code: "invalid" });
    await expect(l.commit("rsv_bad")).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("placement dry-run route", () => {
  const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
  const membership = {
    fetch: async () => Response.json({ data: { memberships: [{ kind: "role_assignment", role: "owner", scope: { kind: "organization", orgId: "588df0a7-5520-4f96-a6bf-0da326e9daa0" } }] } }),
  } as unknown as Fetcher;

  async function dry(body: unknown) {
    const { route } = await import("@storage-hub-worker/router");
    return route(
      new Request(`https://h/v1/organizations/${ORG}/storage/placement:dry-run`, {
        method: "POST",
        headers: { "x-actor-subject-id": "usr_1", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { ENVIRONMENT: "t", MEMBERSHIP_WORKER: membership },
    );
  }

  it("plans a proposed primary and backup", async () => {
    const res = await dry({
      assets: [{ id: "ast_1", sizeBytes: 10 }, { id: "ast_2", sizeBytes: 10 }],
      connections: [{ id: "con_r2", role: "primary", failureDomain: { provider: "s3" } }, { id: "con_gd", role: "backup", failureDomain: { provider: "google" } }],
    });
    const d = ((await res.json()) as { data: { source: string; underReplicated: number; plans: { targets: string[] }[] } }).data;
    expect(d.source).toBe("proposed");
    expect(d.underReplicated).toBe(0);
    expect(d.plans.every((p) => p.targets.length === 2)).toBe(true);
  });

  it("validates its input", async () => {
    expect((await dry({ assets: [] })).status).toBe(400);
    expect((await dry({ assets: [{ id: "a", sizeBytes: -1 }] })).status).toBe(400);
    expect((await dry({ assets: [{ id: "a", sizeBytes: 1 }], connections: [{ id: "c", role: "mirror" }] })).status).toBe(400);
  });
});

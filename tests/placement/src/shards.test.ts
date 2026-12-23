import { evaluate, lossesLeft, planShards, withShards, type HeldCopy, type HeldShard, type PlacementConnection } from "@saas/placement";

const conn = (id: string, over: Partial<PlacementConnection> = {}): PlacementConnection => ({ id, role: "primary", state: "active", mode: "rw", breaker: "closed", priority: 5, capBytes: null, usedBytes: 0, failureDomain: { provider: id.split("-")[0]! }, ...over });
const six = ["a", "b", "c", "d", "e", "f"].map((p) => conn(p));
const pool = (cs: PlacementConnection[]) => ({ members: cs.map((c) => c.id) });
const shard = (index: number, connectionId: string, state: "ok" | "bad" = "ok"): HeldShard => ({ id: `shd_${index}_${connectionId}`, index, connectionId, state });
const plan = (held: HeldShard[], cs = six, total = 6) => planShards("ast_1", 100, total, held, cs, pool(cs), "provider");

describe("where shards go", () => {
  it("each on a connection of its own, and the same for the same photo", () => {
    const p = plan([]);
    expect(new Set(p.missing.map((m) => m.target)).size).toBe(6);
    expect(plan([])).toEqual(p);
    expect(p).toMatchObject({ good: 0, readable: 0, extra: [] });
  });

  it("with different providers before the same one twice", () => {
    const cs = [conn("x-1"), conn("x-2"), conn("x-3"), conn("y-1"), conn("z-1")];
    expect(new Set(plan([], cs, 3).missing.map((m) => m.target!.split("-")[0]))).toEqual(new Set(["x", "y", "z"]));
  });

  it("nowhere, when there is nowhere, and says why", () => {
    const p = plan([], six.slice(0, 5));
    expect(p.missing.filter((m) => m.target === null)).toEqual([{ index: 5, target: null, replaces: null, reason: "no_connection" }]);
    const full = six.map((c, i) => (i ? c : { ...c, capBytes: 10 }));
    expect(plan([], full).missing.at(-1)).toMatchObject({ target: null, reason: "connections_full" });
  });

  it("a bad one is made good where it is; one on its way out, elsewhere, and goes after", () => {
    const all = six.map((c, i) => shard(i, c.id));
    expect(plan(all)).toEqual({ good: 6, readable: 6, missing: [], extra: [] });
    expect(plan(all.map((h) => (h.index === 2 ? { ...h, state: "bad" } : h))).missing).toEqual([{ index: 2, target: "c", replaces: "shd_2_c", reason: null }]);
    const cs = [...six.map((c) => (c.id === "b" ? { ...c, state: "draining" as const } : c)), conn("g")];
    expect(plan(all, cs)).toMatchObject({ good: 5, readable: 6, missing: [{ index: 1, target: "g" }], extra: [] });
    expect(plan([...all, shard(1, "g")], cs)).toMatchObject({ missing: [], extra: ["shd_1_b"] });
  });

  it("one on a computer that has been away for days is made again elsewhere, and there is one too many when it is back", () => {
    const all = six.map((c, i) => shard(i, c.id));
    const cs = (away: boolean) => [...six.map((c) => (c.id === "b" && away ? { ...c, breaker: "open" as const, away } : c)), conn("g")];
    expect(plan(all, cs(true))).toMatchObject({ good: 5, readable: 6, missing: [{ index: 1, target: "g", replaces: null }], extra: [] });
    // It will never be back: once it is emptied, its shard is given up.
    const gone = cs(true).map((c) => (c.id === "b" ? { ...c, state: "draining" as const } : c));
    expect(plan(all, gone)).toMatchObject({ readable: 6, missing: [{ index: 1, target: "g" }], extra: [] });
    expect(plan([...all, shard(1, "g")], gone).extra).toEqual(["shd_1_b"]);
    // Nothing is asked of it meanwhile.
    expect(plan([...all, shard(1, "g")], cs(true))).toMatchObject({ good: 6, missing: [], extra: [] });
    expect(plan([...all, shard(1, "g")], cs(false)).extra).toHaveLength(1);
  });

  it("two in one place are one too many", () => {
    const same = { failureDomain: { provider: "p", account: "me" }, rootPath: "r" };
    const cs = [conn("a", same), conn("b", same), conn("c"), conn("d")];
    expect(plan([shard(0, "a"), shard(1, "b")], cs, 3).missing.map((m) => m.index)).toEqual([1, 2]);
  });
});

describe("what a photo with shards is worth", () => {
  it("how many losses are left", () => {
    expect([lossesLeft(0, 6, 4), lossesLeft(0, 4, 4), lossesLeft(0, 3, 4), lossesLeft(1, 3, 4), lossesLeft(2, 0, 4), lossesLeft(1, 5, 4)]).toEqual([3, 1, 0, 1, 2, 3]);
  });

  const copy = (connectionId: string, state: "ok" | "bad" = "ok", over: Partial<HeldCopy> = {}): HeldCopy => ({ id: `rep_${connectionId}`, connectionId, state, ...over });
  const look = (copies: HeldCopy[], held: HeldShard[], over = {}) => withShards(evaluate("ast_1", 10, copies, six, [], "provider", 0), copies, six, { k: 4, plan: plan(held), wanted: true, wholeToo: false, ...over }, 0);
  const all = six.map((c, i) => shard(i, c.id));

  it("keeps every whole copy until the last shard is there", () => {
    for (let n = 0; n < 6; n++) expect(look([copy("a"), copy("b")], all.slice(0, n))).toMatchObject({ extra: [], state: "under" });
    expect(look([copy("a"), copy("b", "bad")], all)).toMatchObject({ state: "ok", missing: [], extra: [{ copyId: "rep_a", why: "sharded" }, { copyId: "rep_b", why: "sharded" }] });
    expect(look([copy("a", "ok", { lockedUntil: 5 })], all).extra).toEqual([]);
  });

  it("is not lost because computers are away", () => {
    const cs = six.map((c, i) => (i < 3 ? { ...c, breaker: "open" as const, away: true } : c));
    const e = (copies: HeldCopy[]) => withShards(evaluate("ast_1", 10, copies, cs, [], "provider", 0), copies, cs, { k: 4, plan: plan(all, cs), wanted: true, wholeToo: false }, 0);
    expect(e([]).state).toBe("under");
    expect(e([copy("a")])).toMatchObject({ state: "under", extra: [] });
  });

  it("is lost, or nearly, when that is so", () => {
    expect(look([], all).state).toBe("ok");
    expect(look([], all.slice(1)).state).toBe("under");
    expect(look([], all.slice(2)).state).toBe("last_copy");
    expect(look([], all.slice(3)).state).toBe("lost");
    expect(look([copy("a")], all.slice(3)).state).toBe("last_copy");
    expect(look([copy("a", "bad")], []).state).toBe("lost");
  });
});

/** The worlds a photo can be in, and what is done about it, one step at a time in any order: it is never lost, and in the end it is as it should be. */
it("in any world: whatever is done in whatever order, it is not lost by it", () => {
  let x = 7;
  const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
  const pick = <T>(all: T[]): T => all[Math.floor(random() * all.length)]!;
  for (let round = 0; round < 400; round++) {
    const [k, m] = pick([[2, 1], [4, 2], [3, 3]]);
    const cs = Array.from({ length: k + m + Math.floor(random() * 3) }, (_, i) => conn(`c${i}`, { state: random() < 0.15 ? "draining" : "active", failureDomain: { provider: `p${Math.floor(random() * 5)}` } }));
    let copies: HeldCopy[] = cs.filter(() => random() < 0.3).map((c) => ({ id: `rep_${c.id}`, connectionId: c.id, state: random() < 0.2 ? "bad" : "ok" }));
    let held: HeldShard[] = cs.flatMap((c) => (random() < 0.6 ? [shard(Math.floor(random() * (k + m)), c.id, random() < 0.2 ? "bad" : "ok")] : []));
    let n = 0;
    const now = () => {
      const p = planShards("ast_1", 100, k + m, held, cs, pool(cs), "provider");
      return { p, e: withShards(evaluate("ast_1", 100, copies, cs, [], "provider", 0), copies, cs, { k, plan: p, wanted: true, wholeToo: false }, 0) };
    };
    const left = () => lossesLeft(copies.filter((c) => c.state === "ok").length, new Set(held.filter((h) => h.state === "ok").map((h) => h.index)).size, k);
    if (left() === 0) continue;
    for (let step = 0; ; step++) {
      expect(step).toBeLessThan(100);
      const { p, e } = now();
      const todo = [
        ...p.missing.filter((y) => y.target).map((y) => () => void (held = [...held.filter((h) => h.id !== y.replaces), { id: `new_${n++}`, index: y.index, connectionId: y.target!, state: "ok" as const }])),
        ...p.extra.map((id) => () => void (held = held.filter((h) => h.id !== id))),
        ...e.extra.map((y) => () => void (copies = copies.filter((c) => c.id !== y.copyId))),
      ];
      if (todo.length === 0) break;
      pick(todo)();
      expect(left()).toBeGreaterThan(0);
    }
    const { p, e } = now();
    if (p.missing.length === 0) expect([e.state, copies.length, held.length]).toEqual(["ok", 0, k + m]);
    else expect(p.missing.every((y) => y.target === null)).toBe(true);
  }
});

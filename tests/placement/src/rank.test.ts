import { canTake, fillOf, place, rank, STRATEGIES, type PlacementConnection } from "@saas/placement";

export function conn(id: string, over: Partial<PlacementConnection> = {}): PlacementConnection {
  return { id, role: "primary", state: "active", mode: "rw", breaker: "closed", priority: 5, capBytes: null, usedBytes: 0, failureDomain: { provider: id.split("-")[0]! }, ...over };
}
const ids = (cs: PlacementConnection[]) => cs.map((c) => c.id);

describe("rendezvous", () => {
  it.each([2, 3, 5, 10, 20])("moves about 1/n of new writes, all of them to the new connection, when connection %i is added", (n) => {
    const pool = Array.from({ length: n }, (_, i) => conn(`r2-${i}`));
    const N = 6000;
    let moved = 0;
    for (let i = 0; i < N; i++) {
      const [before, after] = [rank(`ast_${n}_${i}`, pool.slice(0, -1))[0]!.id, rank(`ast_${n}_${i}`, pool)[0]!.id];
      if (before === after) continue;
      expect(after).toBe(`r2-${n - 1}`);
      moved++;
    }
    // Five standard deviations of a fair draw: it fails for a broken hash, not for bad luck.
    const [p, sd] = [1 / n, Math.sqrt((1 / n) * (1 - 1 / n) / N)];
    expect(Math.abs(moved / N - p)).toBeLessThan(5 * sd);
  });

  it("keeps every other photo's whole order, not only its first choice", () => {
    const pool = Array.from({ length: 6 }, (_, i) => conn(`r2-${i}`));
    for (let i = 0; i < 300; i++) expect(ids(rank(`ast_${i}`, pool)).filter((x) => x !== "r2-3")).toEqual(ids(rank(`ast_${i}`, pool.filter((c) => c.id !== "r2-3"))));
  });
});

describe("every strategy", () => {
  const pool = [conn("a", { capBytes: 100, usedBytes: 50, priority: 3, latencyMs: 80 }), conn("b", { capBytes: 100, usedBytes: 10, priority: 9 }), conn("c", { quotaUsed: 70, quotaTotal: 100, priority: 9, latencyMs: 20 }), conn("d", { usedBytes: 5, latencyMs: 200 })];
  it.each(STRATEGIES)("%s: lists each connection once, the same way whatever order they came in", (s) => {
    for (let i = 0; i < 200; i++) {
      const got = ids(rank(`ast_${i}`, pool, s));
      expect([...got].sort()).toEqual(["a", "b", "c", "d"]);
      expect(ids(rank(`ast_${i}`, [...pool].reverse(), s))).toEqual(got);
    }
    expect(rank("ast_1", [], s)).toEqual([]);
  });

  it("priority_fill fills the most preferred first, then the next", () => {
    const at = (used: number) => place("ast_1", 1, [conn("hi-1", { priority: 9, capBytes: 100, usedBytes: used }), conn("lo-1", { priority: 1 })], [{ from: ["hi-1", "lo-1"], count: 1, strategy: "priority_fill" }]).targets;
    expect([at(0), at(89), at(90)]).toEqual([["hi-1"], ["hi-1"], ["lo-1"]]);
  });

  it("balance takes the emptiest, by the owner's limit or the provider's", () => {
    expect(ids(rank("ast_1", pool, "balance"))).toEqual(["d", "b", "a", "c"]);
  });

  it("latency takes the quickest, and one never measured last", () => {
    expect(ids(rank("ast_1", pool, "latency"))).toEqual(["c", "a", "d", "b"]);
  });

  it("two_choices keeps connections nearly level, where one random choice does not", () => {
    const run = (strategy: "two_choices" | "rendezvous") => {
      const cs = Array.from({ length: 10 }, (_, i) => conn(`r2-${i}`, { capBytes: 10_000 }));
      for (let i = 0; i < 5000; i++) rank(`ast_${i}`, cs, strategy)[0]!.usedBytes++;
      return Math.max(...cs.map((c) => c.usedBytes)) - Math.min(...cs.map((c) => c.usedBytes));
    };
    expect(run("two_choices")).toBeLessThan(15);
    expect(run("rendezvous")).toBeGreaterThan(30);
  });
});

describe("room", () => {
  it("is what both the owner's limit and the provider's leave", () => {
    expect(canTake(conn("a", { capBytes: 100, usedBytes: 90, quotaUsed: 0, quotaTotal: 1000 }), 11)).toBe(false);
    expect(canTake(conn("a", { capBytes: 1000, quotaUsed: 95, quotaTotal: 100 }), 6)).toBe(false);
    expect(canTake(conn("a", { capBytes: 1000, quotaUsed: 95, quotaTotal: 100 }), 5)).toBe(true);
    expect(canTake(conn("a", { quotaUsed: 95, quotaTotal: null }), 1e12)).toBe(true);
    expect(fillOf(conn("a", { capBytes: 100, usedBytes: 10, quotaUsed: 60, quotaTotal: 100 }))).toBe(0.6);
  });

  it("goes past a connection that is nearly full while another can take the file, and uses it when none can", () => {
    const cs = [conn("a-1", { capBytes: 100, usedBytes: 92 }), conn("b-1", { capBytes: 100, usedBytes: 10 })];
    for (let i = 0; i < 50; i++) expect(place(`ast_${i}`, 5, cs).targets).toEqual(["b-1"]);
    expect(place("ast_1", 5, [cs[0]!]).targets).toEqual(["a-1"]);
    expect(place("ast_1", 9, [cs[0]!])).toMatchObject({ targets: [], underReplicated: true, reasons: ["connections_full"] });
  });
});

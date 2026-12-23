import { evaluate, fillOf, HIGH_WATER, moveFor, rank, roleGroups, type CopyGroup, type HeldCopy, type PlacementConnection, type Strategy } from "@saas/placement";
import { conn } from "./rank.test";

const ok = (connectionId: string, over: Partial<HeldCopy> = {}): HeldCopy => ({ id: `rep_${connectionId}`, connectionId, state: "ok", ...over });
const group = (conns: PlacementConnection[], strategy: Strategy, count = 1): CopyGroup[] => [{ from: conns.map((c) => c.id), count, strategy, pool: "p" }];
const spread = { spread: true } as const;

describe("spreading", () => {
  it("gives a new connection its share, moves nothing else, and nothing the second time", () => {
    const old = Array.from({ length: 3 }, (_, i) => conn(`r2-${i}`));
    const all = [...old, conn("r2-new")];
    let moved = 0;
    for (let i = 0; i < 2000; i++) {
      const id = `ast_${i}`;
      const from = rank(id, old)[0]!.id;
      const m = moveFor(id, 1, [ok(from)], all, group(all, "rendezvous"), null, spread);
      if (!m) continue;
      moved++;
      expect(m).toEqual({ copyId: `rep_${from}`, from, to: "r2-new" });
      expect(moveFor(id, 1, [ok("r2-new")], all, group(all, "rendezvous"), null, spread)).toBeNull();
    }
    expect(moved).toBeGreaterThan(420);
    expect(moved).toBeLessThan(580);
  });

  it("levels a balanced pool and then stops, without trading photos back and forth", () => {
    const cs = [conn("a-1", { capBytes: 1000, usedBytes: 700 }), conn("b-1", { capBytes: 1000 }), conn("c-1", { capBytes: 1000, usedBytes: 100 })];
    const at = new Map<string, string>(Array.from({ length: 80 }, (_, i) => [`ast_${i}`, i < 70 ? "a-1" : "c-1"]));
    let moves = 0;
    for (let pass = 0; pass < 5; pass++) {
      let n = 0;
      for (const [id, on] of at) {
        const m = moveFor(id, 10, [ok(on)], cs, group(cs, "balance"), null, spread);
        if (!m) continue;
        n++;
        cs.find((c) => c.id === m.from)!.usedBytes -= 10;
        cs.find((c) => c.id === m.to)!.usedBytes += 10;
        at.set(id, m.to!);
      }
      moves += n;
      if (pass > 0) expect(n).toBe(0);
    }
    expect(Math.max(...cs.map((c) => fillOf(c)!)) - Math.min(...cs.map((c) => fillOf(c)!))).toBeLessThan(0.1);
    expect(moves).toBeLessThan(60);
  });

  it("goes up in priority, and nowhere for latency", () => {
    const cs = [conn("lo-1", { priority: 1, latencyMs: 900 }), conn("hi-1", { priority: 9, latencyMs: 1 })];
    expect(moveFor("a", 1, [ok("lo-1")], cs, group(cs, "priority_fill"), null, spread)?.to).toBe("hi-1");
    expect(moveFor("a", 1, [ok("hi-1")], cs, group(cs, "priority_fill"), null, spread)).toBeNull();
    expect(moveFor("a", 1, [ok("lo-1")], cs, group(cs, "latency"), null, spread)).toBeNull();
  });

  it("lets go of a copy no rule asks for, unless only one pool was meant", () => {
    const cs = [conn("a-1"), conn("b-1")];
    const only = [{ from: ["a-1"], count: 1, pool: "p" }];
    expect(moveFor("a", 1, [ok("a-1"), ok("b-1")], cs, only, null, spread)).toEqual({ copyId: "rep_b-1", from: "b-1", to: null });
    expect(moveFor("a", 1, [ok("a-1"), ok("b-1")], cs, only, null, { spread: true, pool: "p" })).toBeNull();
  });
});

describe("relieving", () => {
  const full = conn("a-1", { capBytes: 100, usedBytes: 95 });
  it("moves off the full one, to one with room to spare, or not at all", () => {
    const to = (other: Partial<PlacementConnection>) => moveFor("x", 5, [ok("a-1")], [full, conn("b-1", other)], group([full, conn("b-1")], "rendezvous"), null, { relieve: "a-1" });
    expect(to({ capBytes: 100, usedBytes: 50 })).toEqual({ copyId: "rep_a-1", from: "a-1", to: "b-1" });
    expect(to({ capBytes: 100, usedBytes: 76 })).toBeNull(); // it would be nearly full itself
    expect(to({ breaker: "open" })).toBeNull();
    expect(moveFor("x", 5, [ok("a-1")], [full, conn("s-1", { role: "spare" })], roleGroups([full]), null, { relieve: "a-1" })).toBeNull();
  });

  it("never puts two copies with one provider that were with two", () => {
    const cs = [conn("google-1", { capBytes: 100, usedBytes: 95 }), conn("r2-1"), conn("r2-2"), conn("nas-1")];
    for (let i = 0; i < 50; i++) expect(moveFor(`a${i}`, 1, [ok("google-1"), ok("r2-1")], cs, group(cs, "rendezvous", 2), "provider", { relieve: "google-1" })?.to).toBe("nas-1");
  });
});

it("leaves alone a photo that lacks a copy, has one locked or read-only, or is on its way already", () => {
  const cs = [conn("lo-1", { priority: 1 }), conn("hi-1", { priority: 9 })];
  const g = group(cs, "priority_fill");
  expect(moveFor("a", 1, [ok("lo-1", { lockedUntil: 2 })], cs, g, null, spread, 1)).toBeNull();
  expect(moveFor("a", 1, [ok("lo-1", { going: true })], cs, g, null, spread)).toBeNull();
  expect(moveFor("a", 1, [ok("lo-1")], [{ ...cs[0]!, mode: "append" }, cs[1]!], g, null, spread)).toBeNull();
  expect(moveFor("a", 1, [ok("lo-1")], cs, [...g, { from: ["gone"], count: 1 }], null, spread)).toBeNull();
});

it("once the copy is where it was to go, the old one is what is too much, and never before", () => {
  const cs = [conn("lo-1", { priority: 1 }), conn("hi-1", { priority: 9 })];
  const g = group(cs, "priority_fill");
  expect(evaluate("a", 1, [ok("lo-1", { going: true })], cs, g).extra).toEqual([]);
  expect(evaluate("a", 1, [ok("lo-1", { going: true }), ok("hi-1")], cs, g).extra).toEqual([{ copyId: "rep_lo-1", connectionId: "lo-1", why: "outside" }]);
  expect(HIGH_WATER).toBe(0.9);
});

import { evaluate, place, riskOf, roleGroups, type CopyGroup, type HeldCopy, type PlacementConnection } from "@saas/placement";
import { conn } from "./rank.test";

const ok = (connectionId: string, over: Partial<HeldCopy> = {}): HeldCopy => ({ id: `rep_${connectionId}`, connectionId, state: "ok", ...over });
const bad = (connectionId: string): HeldCopy => ok(connectionId, { state: "bad" });
const look = (copies: HeldCopy[], conns: PlacementConnection[], groups: CopyGroup[] = roleGroups(conns), size = 10) => evaluate("ast_1", size, copies, conns, groups);
const targets = (e: ReturnType<typeof look>) => e.missing.map((m) => m.target);

describe("what a photo is missing", () => {
  const two = [conn("r2-1"), conn("google-1", { role: "backup" })];

  it("nothing, when each copy is where it belongs", () => {
    expect(look([ok("r2-1"), ok("google-1")], two)).toEqual({ wanted: 2, held: 2, missing: [], extra: [], state: "ok" });
  });

  it("a copy on a backup that is new", () => {
    expect(look([ok("r2-1")], two)).toMatchObject({ wanted: 2, held: 1, state: "last_copy", missing: [{ target: "google-1", replaces: null, spilled: false, reason: null }] });
  });

  it("a damaged copy is made good where it is", () => {
    const cs = [conn("r2-1"), conn("r2-2"), conn("r2-3"), conn("google-1", { role: "backup" })];
    for (const id of ["r2-1", "r2-2", "r2-3"]) expect(look([bad(id), ok("google-1")], cs).missing).toEqual([{ target: id, replaces: `rep_${id}`, spilled: false, reason: null }]);
  });

  it("and elsewhere when that connection no longer takes files; the bad one then goes", () => {
    const cs = [conn("r2-1", { breaker: "open" }), conn("r2-2"), conn("google-1", { role: "backup" })];
    expect(look([bad("r2-1"), ok("google-1")], cs).missing).toEqual([{ target: "r2-2", replaces: null, spilled: false, reason: null }]);
    expect(look([bad("r2-1"), ok("r2-2"), ok("google-1")], cs).extra).toEqual([{ copyId: "rep_r2-1", connectionId: "r2-1", why: "bad" }]);
  });

  it("an outage alone is not a loss: the copy on a tripped connection still counts", () => {
    expect(look([ok("r2-1"), ok("google-1")], [two[0]!, { ...two[1]!, breaker: "open" }]).missing).toEqual([]);
  });

  it("a computer that has been away for days is not relied on, and its copies are not lost", () => {
    const away = { ...two[1]!, breaker: "open" as const, away: true };
    const b2 = conn("b2-1", { role: "backup" });
    // One copy on the bucket, and one on either of the others.
    const either: CopyGroup[] = [{ from: ["r2-1"], count: 1 }, { from: ["google-1", "b2-1"], count: 1 }];
    expect(look([ok("r2-1"), ok("google-1")], [two[0]!, away])).toMatchObject({ held: 1, state: "under", extra: [], missing: [{ target: null, reason: "connections_unavailable" }] });
    expect(look([ok("r2-1"), ok("google-1")], [two[0]!, away, b2], either)).toMatchObject({ held: 1, state: "under", extra: [], missing: [{ target: "b2-1" }] });
    // Even the only copy: it is one, and it is at risk.
    expect(look([ok("google-1")], [two[0]!, away])).toMatchObject({ held: 0, state: "last_copy", missing: [{ target: "r2-1" }, { target: null }] });
    expect(look([ok("google-1")], [{ ...away, role: "primary" }]).state).toBe("last_copy");
    // Two connections to one folder there show one file twice.
    const same = { failureDomain: { provider: "home", account: "disk" }, rootPath: "disk/pixelroll" };
    expect(look([ok("google-1"), ok("google-2")], [{ ...away, ...same }, { ...away, ...same, id: "google-2" }]).state).toBe("last_copy");
    // It got its other copy: safe without the one that is away, which stays.
    expect(look([ok("r2-1"), ok("google-1"), ok("b2-1")], [two[0]!, away, b2], either)).toMatchObject({ held: 2, state: "ok", missing: [], extra: [] });
    // Unless it is emptied, because it will never be back; and then only once the photo is safe without it.
    const gone = { ...away, state: "draining" as const };
    expect(look([ok("r2-1"), ok("google-1"), ok("b2-1")], [two[0]!, gone, b2], either)).toMatchObject({ state: "ok", extra: [{ connectionId: "google-1", why: "draining" }] });
    expect(look([ok("r2-1"), ok("google-1")], [two[0]!, gone, b2], either)).toMatchObject({ state: "under", extra: [], missing: [{ target: "b2-1" }] });
    expect(look([ok("google-1")], [gone])).toMatchObject({ state: "last_copy", extra: [] });
    // Nothing is taken from elsewhere for its sake.
    expect(look([ok("r2-1", { state: "ok" }), ok("google-1")], [{ ...two[0]!, state: "draining" }, away])).toMatchObject({ held: 0, extra: [] });
  });

  it("says why there is nowhere to put it", () => {
    const why = (over: Partial<PlacementConnection>) => look([ok("r2-1")], [two[0]!, { ...two[1]!, ...over }]).missing;
    expect(why({ capBytes: 5 })).toEqual([{ target: null, replaces: null, spilled: false, reason: "connections_full" }]);
    expect(why({ state: "paused" })[0]!.reason).toBe("connections_unavailable");
    expect(why({ breaker: "open" })[0]!.reason).toBe("connections_unavailable");
    expect(why({ mode: "ro" })[0]!.reason).toBe("connections_read_only");
    expect(look([ok("r2-1")], [two[0]!], [{ from: ["r2-1"], count: 1 }, { from: [], count: 1 }]).missing[0]!.reason).toBe("no_connection");
  });

  it("spills to a spare while the backup is full, and that copy will do until there is room", () => {
    const full = [two[0]!, { ...two[1]!, capBytes: 5 }, conn("webdav-1", { role: "spare" })];
    expect(look([ok("r2-1")], full).missing).toEqual([{ target: "webdav-1", replaces: null, spilled: true, reason: null }]);
    expect(look([ok("r2-1"), ok("webdav-1")], full)).toMatchObject({ missing: [], extra: [], state: "ok" });
    const roomy = [two[0]!, two[1]!, full[2]!];
    expect(targets(look([ok("r2-1"), ok("webdav-1")], roomy))).toEqual(["google-1"]);
    expect(look([ok("r2-1"), ok("google-1"), ok("webdav-1")], roomy).extra).toEqual([{ copyId: "rep_webdav-1", connectionId: "webdav-1", why: "spare" }]);
  });

  it("two connections to one folder hold one copy between them", () => {
    const same = { failureDomain: { provider: "s3:r2", account: "h/photos" }, rootPath: "pix" };
    const cs = [conn("a", same), conn("b", { ...same, role: "backup" })];
    expect(look([ok("a"), ok("b")], cs)).toMatchObject({ held: 1, state: "last_copy", missing: [{ target: null }], extra: [] });
    expect(place("ast_1", 10, cs)).toMatchObject({ targets: ["a"], underReplicated: true });
    expect(look([ok("a"), ok("b")], [cs[0]!, { ...cs[1]!, rootPath: "other" }]).held).toBe(2);
  });

  it("gives a shared connection's copy to the place only it can fill", () => {
    const cs = [conn("a-1"), conn("b-1")];
    const groups = [{ from: ["a-1", "b-1"], count: 1 }, { from: ["a-1"], count: 1 }];
    expect(look([ok("a-1"), ok("b-1")], cs, groups).missing).toEqual([]);
    expect(targets(look([ok("a-1")], cs, groups))).toEqual(["b-1"]);
  });
});

describe("what may go", () => {
  const cs = [conn("r2-1", { state: "draining" }), conn("r2-2"), conn("google-1", { role: "backup" })];

  it("a copy on a connection being emptied, once the others are all there", () => {
    expect(look([ok("r2-1"), ok("google-1")], cs)).toMatchObject({ missing: [{ target: "r2-2" }], extra: [], state: "ok" });
    expect(look([ok("r2-1"), ok("r2-2"), ok("google-1")], cs).extra).toEqual([{ copyId: "rep_r2-1", connectionId: "r2-1", why: "draining" }]);
  });

  it("never the only copy, whatever is wanted of it", () => {
    expect(look([ok("r2-1")], [cs[0]!]).extra).toEqual([]);
    expect(look([ok("r2-1"), bad("r2-2")], [cs[0]!, { ...cs[1]!, breaker: "open" }]).extra).toEqual([]);
    expect(look([], []).state).toBe("lost");
  });

  it("not while it is locked, on a connection that stays; one being emptied lets go of it", () => {
    const at = (state: "active" | "draining", lockedUntil: number) => {
      const conns = [conn("r2-1", { state, role: "spare" }), cs[1]!, cs[2]!];
      return evaluate("ast_1", 10, [ok("r2-1", { lockedUntil }), ok("r2-2"), ok("google-1")], conns, roleGroups(conns), "provider", 1000).extra.map((x) => x.why);
    };
    expect([at("active", 1001), at("active", 1000)]).toEqual([[], ["spare"]]);
    expect([at("draining", 1001), at("draining", 1000)]).toEqual([["draining"], ["draining"]]);
  });
});

/** mulberry32: the same worlds on every run. */
function dice(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("in any world", () => {
  it("doing what it says ends, reaches every copy that has a place, and never leaves fewer copies than there were or are wanted", () => {
    for (let seed = 1; seed <= 3000; seed++) {
      const roll = dice(seed);
      const of = <T>(xs: readonly T[]): T => xs[Math.floor(roll() * xs.length)]!;
      const conns = Array.from({ length: 1 + Math.floor(roll() * 7) }, (_, i) =>
        conn(`${of(["r2", "google", "nas"])}-${i}`, { role: of(["primary", "backup", "backup", "spare"]), state: of(["active", "active", "active", "active", "paused", "draining"]), mode: of(["rw", "rw", "rw", "ro"]), breaker: of(["closed", "closed", "closed", "open"]), capBytes: of([null, null, 5, 100]) }),
      );
      const groups = roll() < 0.5 ? roleGroups(conns) : Array.from({ length: 1 + Math.floor(roll() * 3) }, () => ({ from: conns.filter(() => roll() < 0.6).map((c) => c.id), count: 1 + Math.floor(roll() * 2), strategy: of(["rendezvous", "balance", "two_choices"] as const) }));
      let copies: HeldCopy[] = conns.filter(() => roll() < 0.5).map((c) => ok(c.id, roll() < 0.3 ? { state: "bad" } : {}));
      const safe = () => copies.filter((c) => c.state === "ok").length;
      let rounds = 0;
      for (;;) {
        if (++rounds > 12) throw new Error(`seed ${seed} never settles`);
        const had = safe();
        const e = evaluate("ast_1", 10, copies, conns, groups);
        const todo = e.missing.filter((m) => m.target !== null);
        if (had > 0) for (const m of todo) copies = [...copies.filter((c) => c.id !== m.replaces), ok(m.target!)];
        expect(new Set(copies.map((c) => c.connectionId)).size).toBe(copies.length);
        const gone = new Set(e.extra.map((x) => x.copyId));
        copies = copies.filter((c) => !gone.has(c.id));
        if (had > 0) expect(safe()).toBeGreaterThanOrEqual(1);
        if (gone.size) expect(safe()).toBeGreaterThanOrEqual(Math.min(had, e.wanted));
        if (had === 0 || (todo.length === 0 && gone.size === 0)) break;
      }
      const end = evaluate("ast_1", 10, copies, conns, groups);
      if (safe() > 0) expect(end.missing.every((m) => m.target === null && m.reason !== null)).toBe(true);
    }
  });
});

describe("the order of repairs", () => {
  it("last copy, then lost copies, then copies that never were, then made files; favourites first, the trash last", () => {
    const at = (over: Partial<Parameters<typeof riskOf>[0]> = {}) => riskOf({ held: 1, lost: true, missing: 1, favourite: false, trashed: false, ...over });
    const order = [at({ favourite: true }), at(), at({ held: 2, favourite: true }), at({ held: 2 }), at({ lost: false }), at({ lost: false, held: 2 }), at({ missing: 0, favourite: true }), at({ missing: 0 })];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(at({ trashed: true, favourite: true })).toBeGreaterThan(at());
  });
});

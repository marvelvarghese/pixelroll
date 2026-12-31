import type { PhotoAsset } from "@saas/contracts/photos";
import { cornerOf, fitOf, layoutOf, move, placeAt, rowsBetween, SIZES, step, stretch, type GridSection } from "@web-console-next/components/photos/grid-layout";
import { JoinedSource, ListSource, MonthSource, type Page } from "@web-console-next/components/photos/photo-source";
import { drawn, pinched, settled } from "@web-console-next/components/photos/pinch";
import { readWall, sizeOf } from "@web-console-next/components/photos/wall";

const S = (id: string, count: number, label: string | null = id): GridSection => ({ id, label, count });
const photo = (n: number, month = "2024-05"): PhotoAsset => ({ id: `ast_${month}_${n}`, takenAt: `${month}-10T00:00:00.000Z`, favourite: false }) as PhotoAsset;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("where photos are on the page", () => {
  const sections = [S("a", 10), S("b", 1), S("c", 7)];
  const l = layoutOf(sections, 716); // 4 of 176

  test("a phone gets three in a line, a wide window more", () => {
    expect(layoutOf(sections, 358).columns).toBe(3);
    expect(l.columns).toBe(4);
    expect(l.tile * 4 + l.gap * 3).toBeCloseTo(716);
    expect(layoutOf([], 300).height).toBe(0);
  });

  test("every photo is in just one line, and only lines on the screen are asked for", () => {
    const all = rowsBetween(sections, l, 0, l.height);
    expect(all.filter((r) => r.row >= 0).map((r) => r.to - r.from)).toEqual([4, 4, 2, 1, 4, 3]);
    expect(all.filter((r) => r.row < 0)).toHaveLength(3);
    for (const [i, r] of all.entries()) if (i) expect(r.top).toBeGreaterThan(all[i - 1]!.top);
    const some = rowsBetween(sections, l, l.tops[1]! + 1, l.tops[1]! + 2);
    expect(some.map((r) => [r.section, r.row])).toEqual([[1, -1]]);
    const many = Array.from({ length: 180 }, (_, i) => S(String(i), 278));
    const big = layoutOf(many, 1200);
    expect(rowsBetween(many, big, big.height / 2, big.height / 2 + 900).length).toBeLessThan(10);
  });

  test("five sizes, from one across to many; photos that are small touch", () => {
    const all = (width: number) => Array.from({ length: SIZES }, (_, i) => fitOf(width, i));
    expect(all(390).map((f) => f.columns)).toEqual([1, 3, 5, 9, 15]);
    expect(all(390).map((f) => f.gap)).toEqual([1, 1, 0, 0, 0]);
    for (const width of [320, 599, 600, 716, 1100, 1700]) {
      const fits = all(width);
      for (const [i, f] of fits.entries()) {
        expect(f.tile * f.columns + f.gap * (f.columns - 1)).toBeCloseTo(width);
        if (i) expect(f.columns).toBeGreaterThan(fits[i - 1]!.columns);
      }
    }
  });

  test("a point finds its photo, and a photo its corner", () => {
    for (const size of [0, 2, 4]) {
      const at = layoutOf(sections, 716, size);
      for (const [section, s] of sections.entries())
        for (let index = 0; index < s.count; index++) {
          const c = cornerOf(sections, at, { section, index });
          expect(placeAt(sections, at, c.x + 1, c.y + 1)).toEqual({ section, index });
        }
    }
    expect(placeAt(sections, l, 700, 1)).toEqual({ section: 0, index: 3 });
    expect(placeAt(sections, l, 700, l.height * 2)).toEqual({ section: 2, index: 6 });
    expect(placeAt([], l, 0, 0)).toBeNull();
    expect(placeAt([S("a", 0), S("b", 2)], layoutOf([S("a", 0), S("b", 2)], 716), 0, 0)).toEqual({ section: 1, index: 0 });
  });

  test("keys go across months, and stay put at the ends", () => {
    const go = (section: number, index: number, how: Parameters<typeof move>[3]) => {
      const p = move(sections, 4, { section, index }, how);
      return [p.section, p.index];
    };
    expect(go(0, 9, "right")).toEqual([1, 0]);
    expect(go(0, 0, "left")).toEqual([0, 0]);
    expect(go(0, 6, "down")).toEqual([0, 9]);
    expect(go(0, 9, "down")).toEqual([1, 0]);
    expect(go(2, 2, "up")).toEqual([1, 0]);
    expect(go(1, 0, "up")).toEqual([0, 8]);
    expect(go(2, 6, "down")).toEqual([2, 6]);
    expect(go(0, 5, "rowStart")).toEqual([0, 4]);
    expect(go(0, 8, "rowEnd")).toEqual([0, 9]);
    expect(go(1, 0, "last")).toEqual([2, 6]);
    expect(go(0, 1, "pageDown")).toEqual([2, 0]);
    expect(step(sections, { section: 2, index: 6 }, 1)).toBeNull();
  });

  test("a stretch is the same from either end", () => {
    const want = [{ section: 0, from: 8, to: 10 }, { section: 1, from: 0, to: 1 }, { section: 2, from: 0, to: 3 }];
    expect(stretch(sections, { section: 0, index: 8 }, { section: 2, index: 2 })).toEqual(want);
    expect(stretch(sections, { section: 2, index: 2 }, { section: 0, index: 8 })).toEqual(want);
  });
});

describe("larger and smaller by hand", () => {
  const widths = [400, 200, 100, 50];

  test("the next size takes over where its photos are as large as those before, and none is left out", () => {
    let p = { size: 1, scale: 1 };
    let was = 200;
    for (let i = 0; i < 60; i++) {
      p = pinched(p, 0.96, widths);
      const now = widths[p.size]! * p.scale;
      expect(now).toBeCloseTo(was * 0.96);
      was = now;
    }
    expect(p.size).toBe(3);
    // One hard pull goes over several.
    expect(pinched({ size: 3, scale: 1 }, 8, widths)).toEqual({ size: 0, scale: 1 });
  });

  test("a small tremble does not go to and fro between two sizes", () => {
    let p = pinched({ size: 1, scale: 1 }, 0.65, widths);
    expect(p.size).toBe(2);
    p = pinched(p, 1.03, widths);
    expect(p.size).toBe(2);
  });

  test("let go early it goes back, and later it goes on; beyond the ends it gives a little", () => {
    expect(settled({ size: 1, scale: 0.9 }, widths)).toBe(1);
    expect(settled({ size: 1, scale: 0.78 }, widths)).toBe(2);
    expect(settled({ size: 1, scale: 1.25 }, widths)).toBe(0);
    expect(settled({ size: 0, scale: 3 }, widths)).toBe(0);
    expect(settled({ size: 3, scale: 0.2 }, widths)).toBe(3);
    expect(drawn({ size: 0, scale: 3 }, widths)).toBeLessThan(1.5);
    expect(drawn({ size: 1, scale: 1.2 }, widths)).toBe(1.2);
  });

  test("what the browser kept is taken only as far as it makes sense", () => {
    const first = readWall(null);
    for (const bad of [null, "", "{", "3", "null", '{"wide":9,"narrow":"2","names":1}']) expect(readWall(bad)).toEqual({ names: false, newestLast: false });
    expect(readWall('{"wide":0,"narrow":4,"names":true}')).toEqual({ names: true, newestLast: false, narrow: 4, wide: 0 });
    expect(readWall('{"newestLast":true}').newestLast).toBe(true);
    expect([sizeOf(first, true), sizeOf(first, false), sizeOf({ ...first, narrow: 4 }, true)]).toEqual([1, 2, 4]);
  });
});

describe("a timeline's photos", () => {
  function timeline(counts: Record<string, number>, size = 3) {
    const asked: string[] = [];
    const world = { counts, fail: false };
    const source = new MonthSource({
      buckets: async () => Object.entries(world.counts).map(([bucket, count]) => ({ bucket, count })),
      page: async (bucket, cursor): Promise<Page> => {
        asked.push(`${bucket}/${cursor ?? 0}`);
        if (world.fail) throw new Error("no");
        const from = Number(cursor ?? 0);
        const n = world.counts[bucket]!;
        return { data: Array.from({ length: Math.min(size, n - from) }, (_, i) => photo(from + i, bucket)), meta: { cursor: from + size < n ? String(from + size) : null } };
      },
      keep: (a) => !a.archived,
    });
    return { source, asked, world };
  }

  test("only months that are looked at are read, and only so far", async () => {
    const { source, asked } = timeline({ "2024-05": 8, "2024-04": 100 });
    await tick();
    expect(source.sections().map((s) => [s.label, s.count])).toEqual([["May 2024", 8], ["April 2024", 100]]);
    expect(asked).toEqual([]);
    source.look([{ section: 0, to: 4 }]);
    await tick();
    expect(asked).toEqual(["2024-05/0", "2024-05/3"]);
    expect(source.at({ section: 0, index: 5 })?.id).toBe("ast_2024-05_5");
    expect(source.at({ section: 1, index: 0 })).toBeUndefined();
  });

  test("one that is no longer in the list leaves it, and one that changed is shown so", async () => {
    const { source } = timeline({ "2024-05": 3, "2024-04": 1 });
    await tick();
    await source.ensure(0, 3);
    source.patch([{ ...photo(0), favourite: true }]);
    expect(source.at({ section: 0, index: 0 })?.favourite).toBe(true);
    source.patch([{ ...photo(1), archived: true }]);
    expect(source.sections()[0]!.count).toBe(2);
    source.remove(["ast_2024-05_0", "ast_2024-05_2"]);
    expect(source.sections().map((s) => s.id)).toEqual(["2024-04"]);
  });

  test("after a reload the old photos stay until the new ones are there", async () => {
    const { source, world } = timeline({ "2024-05": 6 });
    await tick();
    await source.ensure(0, 6);
    world.counts = { "2024-06": 1, "2024-05": 5 };
    source.look([{ section: 0, to: 5 }]);
    await source.reload();
    expect(source.sections().map((s) => s.count)).toEqual([1, 5]);
    expect(source.at({ section: 1, index: 4 })).toBeDefined();
    await tick();
    expect(source.find("ast_2024-05_4")).toEqual({ section: 1, index: 4 });
  });

  test("after a reload a long month shows its new photos at once, before the old ones", async () => {
    // Newest first, as the API gives them; 10 of them read, 3 at a time.
    const day = (n: number) => ({ ...photo(n), takenAt: `2024-05-${String(n).padStart(2, "0")}T00:00:00.000Z` });
    let month = Array.from({ length: 10 }, (_, i) => day(20 - i));
    const source = new MonthSource({
      buckets: async () => [{ bucket: "2024-05", count: month.length }],
      page: async (_b, cursor) => ({ data: month.slice(Number(cursor ?? 0), Number(cursor ?? 0) + 3), meta: { cursor: Number(cursor ?? 0) + 3 < month.length ? String(Number(cursor ?? 0) + 3) : null } }),
    });
    await tick();
    await source.ensure(0, 10);
    source.look([{ section: 0, to: 2 }]);
    month = [day(25), ...month.filter((a) => a.id !== day(19).id)];
    await source.reload();
    await tick();
    const ids = Array.from({ length: 10 }, (_, index) => source.at({ section: 0, index })?.id);
    expect(ids).toEqual(month.map((a) => a.id));
    expect(source.find(day(25).id)).toEqual({ section: 0, index: 0 });
    expect(source.find(day(19).id)).toBeNull();
  });

  test("as one wall: a photo has one place, and only the months on the screen are read", async () => {
    const { source, asked } = timeline({ "2024-05": 8, "2024-04": 5, "2024-03": 100 });
    const wall = new JoinedSource(source);
    expect(wall.sections()).toEqual([]);
    await tick();
    expect(wall.sections()).toEqual([{ id: "all", label: null, count: 113 }]);
    wall.look([{ section: 0, from: 8, to: 14 }]);
    await tick();
    await tick();
    expect(asked).toEqual(["2024-04/0", "2024-03/0", "2024-04/3"]);
    expect(wall.at({ section: 0, index: 13 })?.id).toBe("ast_2024-03_0");
    expect(wall.at({ section: 0, index: 7 })).toBeUndefined();
    expect(wall.at({ section: 0, index: -1 })).toBeUndefined();
    expect(wall.find("ast_2024-04_4")).toEqual({ section: 0, index: 12 });
    expect([wall.within(0), wall.within(12), wall.within(13)]).toEqual([{ section: 0, index: 0 }, { section: 1, index: 4 }, { section: 2, index: 0 }]);
    expect(wall.startOf(2)).toBe(13);
    // Chosen from one month into the next: those between are read, and nothing before them.
    await wall.ensure(0, 9, 6);
    expect(asked.filter((a) => a.startsWith("2024-05"))).toEqual(["2024-05/0", "2024-05/3", "2024-05/6"]);
    expect(wall.at({ section: 0, index: 6 })?.id).toBe("ast_2024-05_6");
    wall.remove(["ast_2024-05_0"]);
    expect(wall.find("ast_2024-04_4")).toEqual({ section: 0, index: 11 });
    expect(wall.sections()[0]!.count).toBe(112);
  });

  test("as one wall it says which part could not be read", async () => {
    const { source, world } = timeline({ "2024-05": 2, "2024-04": 2 });
    const wall = new JoinedSource(source);
    await tick();
    world.fail = true;
    await expect(wall.ensure(0, 4, 2)).rejects.toThrow();
    expect([wall.broken(0), wall.broken(0, 1), wall.broken(0, 3)]).toEqual([true, false, true]);
    world.fail = false;
    wall.retry();
    await wall.ensure(0, 4, 2);
    expect(wall.broken(0)).toBe(false);
  });

  test("turned round, the oldest month and its oldest photo come first, also while it is read again", async () => {
    const day = (n: number) => ({ ...photo(n), takenAt: `2024-05-${String(n).padStart(2, "0")}T00:00:00.000Z` });
    let month = Array.from({ length: 8 }, (_, i) => day(i + 1));
    const source = new MonthSource({
      oldestFirst: true,
      buckets: async () => [{ bucket: "2024-06", count: 1 }, { bucket: "2024-05", count: month.length }],
      page: async (_b, cursor) => ({ data: month.slice(Number(cursor ?? 0), Number(cursor ?? 0) + 3), meta: { cursor: Number(cursor ?? 0) + 3 < month.length ? String(Number(cursor ?? 0) + 3) : null } }),
    });
    await tick();
    expect(source.sections().map((s) => s.id)).toEqual(["2024-05", "2024-06"]);
    await source.ensure(0, 8);
    source.look([{ section: 0, to: 2 }]);
    month = [...month, day(20)];
    await source.reload();
    await tick();
    expect(Array.from({ length: 8 }, (_, index) => source.at({ section: 0, index })?.id)).toEqual(month.slice(0, 8).map((a) => a.id));
    await source.ensure(0, 9);
    expect(source.at({ section: 0, index: 8 })?.id).toBe(day(20).id);
  });

  test("a photo whose date changed leaves its month at once", async () => {
    const { source } = timeline({ "2024-05": 3, "2024-04": 2 });
    await tick();
    await source.ensure(0, 3);
    source.patch([{ ...photo(1), takenAt: "2024-04-03T00:00:00.000Z" }]);
    expect(source.sections()[0]!.count).toBe(2);
    expect(source.find(photo(1).id)).toBeNull();
  });

  test("a month that cannot be read says so, and is tried again when asked", async () => {
    const { source, world, asked } = timeline({ "2024-05": 2 });
    await tick();
    world.fail = true;
    source.look([{ section: 0, to: 2 }]);
    await tick();
    expect(source.broken(0)).toBe(true);
    expect(asked).toHaveLength(1);
    world.fail = false;
    source.retry();
    await tick();
    expect(source.broken(0)).toBe(false);
    expect(source.at({ section: 0, index: 1 })).toBeDefined();
  });

  test("a photo from a link is found in its month, however far down", async () => {
    const { source } = timeline({ "2024-05": 10 });
    await tick();
    expect(await source.locate(photo(8))).toEqual({ section: 0, index: 8 });
    expect(await source.locate(photo(99))).toBeNull();
    expect(await source.locate(photo(1, "2019-01"))).toBeNull();
  });
});

describe("a list's photos", () => {
  const list = (n: number, byMonth = false) => {
    let asked = 0;
    const source = new ListSource({
      byMonth,
      page: async (cursor) => {
        asked++;
        const from = Number(cursor ?? 0);
        return { data: Array.from({ length: Math.min(100, n - from) }, (_, i) => photo(from + i, from + i < 150 ? "2024-05" : "2024-04")), meta: { cursor: from + 100 < n ? String(from + 100) : null } };
      },
    });
    return { source, asked: () => asked };
  };

  test("the next page is read near the end of this one", async () => {
    const { source, asked } = list(250);
    await tick();
    source.look([{ section: 0, to: 20 }]);
    await tick();
    expect(asked()).toBe(1);
    source.look([{ section: 0, to: 60 }]);
    await tick();
    expect(source.sections()).toEqual([{ id: "all", label: null, count: 200 }]);
    expect(source.more()).toBe(true);
    await source.ensure(0, 250);
    expect(source.more()).toBe(false);
  });

  test("by month, each photo is where its month is", async () => {
    const { source } = list(200, true);
    await tick();
    await source.ensure(0, 200);
    expect(source.sections().map((s) => [s.id, s.count])).toEqual([["2024-05", 150], ["2024-04", 50]]);
    expect(source.find("ast_2024-04_160")).toEqual({ section: 1, index: 10 });
    expect(source.at({ section: 1, index: 10 })?.id).toBe("ast_2024-04_160");
    await source.reload();
    expect(source.sections().map((s) => s.count)).toEqual([150, 50]);
  });
});

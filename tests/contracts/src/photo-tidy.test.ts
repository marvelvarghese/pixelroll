// What is offered to be tidied away, what counts as a journey, and the samples
// that the two apps are tested with. After a change to the rules:
// WRITE_SAMPLES=1 pnpm test photo-tidy.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BLURRY, kilometres, likeness, sharpness, SMALL_SIDE, tidy, tidyCount, trips, worthANudge, type SmallPicture, type TidyPhoto, type TripPhoto } from "@saas/contracts/photo-tidy";

const file = resolve(process.cwd(), "../../packages/contracts/photo-tidy/samples.json");
const NOW = Date.UTC(2026, 11, 31, 12);
const DAY = 86_400_000;
const at = (days: number, seconds = 0) => NOW - days * DAY + seconds * 1000;

/** The same numbers everywhere: no chance in it. */
const wave = (a: number, b: number, c: number) => Array.from({ length: SMALL_SIDE ** 2 }, (_, i) => Math.round(128 + 60 * Math.sin((i % 16) * a + c) + 50 * Math.cos(Math.floor(i / 16) * b)));
const small = (light: number[], colour: [number, number, number] = [120, 110, 100]): SmallPicture => ({ light, colour });
const hill = small(wave(0.4, 0.3, 0));
const darker = small(wave(0.4, 0.3, 0).map((v) => Math.round(v * 0.8)), [96, 88, 80]);
const moved = small(wave(0.4, 0.3, 0.1));
const other = small(wave(0.9, 0.7, 2));
const blue = small(wave(0.4, 0.3, 0), [60, 90, 180]);
const flat = small(new Array<number>(256).fill(90));

const photo = (key: string, days: number, more: Partial<TidyPhoto> = {}, seconds = 0): TidyPhoto => ({ key, takenAt: at(days, seconds), width: 4000, height: 3000, bytes: 3_000_000, ...more });
const some: { name: string; photos: TidyPhoto[]; keep?: string[] }[] = [
  { name: "nothing", photos: [photo("a", 1), photo("b", 2)] },
  { name: "copies: the original stays, not the one that somebody sent", photos: [photo("sent", 9, { checksum: "x", received: true }), photo("camera", 10, { checksum: "x" }), photo("other size", 10, { checksum: "x", bytes: 5 }), photo("other", 10, { checksum: "y" })] },
  { name: "copies: one that is kept stays, and is not offered", photos: [photo("a", 9, { checksum: "x" }), photo("album", 3, { checksum: "x", kept: true, received: true }), photo("b", 8, { checksum: "x" })] },
  { name: "copies: two that are both kept are nobody's business", photos: [photo("a", 9, { checksum: "x", kept: true }), photo("b", 8, { checksum: "x", kept: true })] },
  { name: "copies of a video, and of a screenshot", photos: [photo("v", 9, { checksum: "x", video: true }), photo("w", 8, { checksum: "x", video: true }), photo("s", 90, { checksum: "z", screenshot: true }), photo("t", 80, { checksum: "z", screenshot: true })] },
  { name: "alike: within a minute of each other, however light", photos: [photo("1", 5, { small: hill }), photo("2", 5, { small: darker, bytes: 3_500_000 }, 20), photo("3", 5, { small: moved }, 70), photo("4", 5, { small: hill }, 140), photo("5", 5, { small: other }, 150), photo("6", 5, { small: blue }, 160)] },
  { name: "alike: what is blurry is not the best", photos: [photo("soft", 5, { small: hill, bytes: 9_000_000, sharp: 0.2 }), photo("clear", 5, { small: hill, sharp: 0.7 }, 3), photo("clear too", 5, { small: hill, sharp: 0.6, bytes: 2_000_000 }, 6)] },
  { name: "alike: only one of two is clear", photos: [photo("soft", 5, { small: hill, sharp: 0.2 }), photo("clear", 5, { small: hill, sharp: 0.7, kept: true }, 3)] },
  { name: "alike: all of one colour says nothing", photos: [photo("1", 5, { small: flat }), photo("2", 5, { small: flat }, 1)] },
  { name: "alike: no videos and no screenshots", photos: [photo("1", 5, { small: hill, video: true }), photo("2", 5, { small: hill, screenshot: true }, 1), photo("3", 5, { small: hill }, 2)] },
  { name: "screenshots from thirty days on", photos: [photo("new", 29, { screenshot: true }), photo("old", 30, { screenshot: true }), photo("older", 300, { screenshot: true, sharp: 0.1 }), photo("album", 300, { screenshot: true, kept: true })] },
  { name: "blurry", photos: [photo("soft", 3, { sharp: BLURRY - 0.01 }), photo("just", 4, { sharp: BLURRY }), photo("nobody knows", 5, { sharp: null }), photo("favourite", 6, { sharp: 0.1, kept: true }), photo("film", 7, { sharp: 0.1, video: true })] },
  { name: "what somebody said to keep", photos: [photo("soft", 3, { sharp: 0.1 }), photo("shot", 90, { screenshot: true }), photo("a", 9, { checksum: "x" }), photo("b", 8, { checksum: "x" })], keep: ["soft", "shot", "a", "b"] },
  { name: "one in each place at most", photos: [photo("a", 9, { checksum: "x", small: hill, sharp: 0.1 }), photo("b", 9, { checksum: "x", small: hill, sharp: 0.1 }, 1), photo("c", 9, { small: hill, sharp: 0.1 }, 2)] },
];

// Pictures to tell sharp from soft by, made the same way everywhere: shapes with stripes on them, and softer ones of that.
const soften = (p: number[], w: number, h: number, by: number, down = by): number[] => {
  let now = p;
  // Three times over, as a lens does it and not as steps.
  for (const [reach, dx, dy] of [0, 1, 2].flatMap(() => [[by, 1, 0], [down, 0, 1]] as const)) {
    if (!reach) continue;
    const from = now;
    now = from.map((_, i) => {
      const [x, y] = [i % w, Math.floor(i / w)];
      let s = 0;
      for (let k = -reach; k <= reach; k++) s += from[Math.min(h - 1, Math.max(0, y + k * dy)) * w + Math.min(w - 1, Math.max(0, x + k * dx))]!;
      return s / (2 * reach + 1);
    });
  }
  return now.map(Math.round);
};
const [SW, SH] = [160, 96];
const board = Array.from({ length: SW * SH }, (_, i) => {
  const [x, y] = [i % SW, Math.floor(i / SW)];
  const large = ((Math.floor((x + y / 3) / 23) * 5 + Math.floor((y + x / 5) / 19) * 7) % 3) * 70;
  return 40 + large + (((x * x + 3 * y) >> 6) % 2 === Math.floor(y / 11) % 2 ? 30 : 0);
});
const pictures: { name: string; width: number; height: number; soft: [number, number] }[] = [
  { name: "sharp", width: SW, height: SH, soft: [0, 0] },
  { name: "a little soft", width: SW, height: SH, soft: [1, 1] },
  { name: "soft", width: SW, height: SH, soft: [4, 4] },
  { name: "a hand that moved", width: SW, height: SH, soft: [5, 0] },
];

const HOME = { lat: 9.93, lon: 76.27 };
const MUNNAR = { lat: 10.09, lon: 77.06 };
const LISBON = { lat: 38.72, lon: -9.14 };
const PORTO = { lat: 41.15, lon: -8.61 };
const TODAY = Math.floor(NOW / DAY);
let n = 0;
/** So many photos on a day this many days ago. */
const on = (ago: number, count: number, place: { lat: number; lon: number } | null, more: Partial<TripPhoto> = {}): TripPhoto[] =>
  Array.from({ length: count }, (_, i) => ({ key: `p${n++}`, takenAt: at(ago, i * 60), day: TODAY - ago, place: place && { lat: place.lat + i * 0.001, lon: place.lon }, ...more }));
const weeks = (from: number, to: number, place = HOME): TripPhoto[] => Array.from({ length: Math.floor((from - to) / 7) + 1 }, (_, i) => on(from - i * 7, 1, place, { town: "Kochi", country: "IN" })).flat();
const munnar = { town: "Munnar", country: "IN" };
const journeys: { name: string; photos: TripPhoto[]; answered?: { firstDay: number; lastDay: number }[] }[] = [
  { name: "two nights in the hills", photos: [...weeks(120, 40), ...on(32, 7, MUNNAR, munnar), ...on(31, 2, null), ...on(31, 1, null, { screenshot: true }), ...on(31, 6, MUNNAR, munnar), ...on(30, 5, MUNNAR, munnar), ...weeks(26, 0)] },
  { name: "it was said no to", photos: [...weeks(120, 40), ...on(32, 10, MUNNAR, munnar), ...on(31, 10, MUNNAR, munnar), ...weeks(26, 0)], answered: [{ firstDay: TODAY - 33, lastDay: TODAY - 32 }] },
  { name: "a day out is no journey, and neither are a few photos", photos: [...weeks(120, 40), ...on(32, 40, MUNNAR, munnar), ...weeks(26, 12), ...on(10, 7, MUNNAR, munnar), ...on(9, 7, MUNNAR, munnar), ...weeks(5, 0)] },
  { name: "still there", photos: [...weeks(120, 5), ...on(2, 20, MUNNAR, munnar), ...on(1, 20, MUNNAR, munnar)] },
  { name: "back, as nothing came for three days", photos: [...weeks(120, 12), ...on(5, 20, MUNNAR, munnar), ...on(3, 20, MUNNAR, munnar)] },
  { name: "two towns in one country, and then another journey", photos: [...weeks(200, 60), ...on(50, 10, LISBON, { town: "Lisbon", country: "PT" }), ...on(47, 9, PORTO, { town: "Porto", country: "PT" }), ...on(46, 3, PORTO, { town: "Vila Nova de Gaia", country: "PT" }), ...on(38, 9, MUNNAR, munnar), ...on(37, 9, MUNNAR, munnar), ...weeks(30, 0)] },
  { name: "nobody knows where home is", photos: [...on(32, 20, MUNNAR, munnar), ...on(31, 20, MUNNAR, munnar), ...weeks(20, 0)] },
  { name: "somebody moved: the first home is no journey", photos: [...weeks(900, 400, HOME), ...weeks(392, 0, LISBON).map((p) => ({ ...p, town: "Lisbon", country: "PT" }))] },
];

const samples = {
  "//": "Made by tests/contracts/src/photo-tidy.test.ts from packages/contracts/src/photo-tidy.ts. Numbers may differ by 0.0005.",
  now: NOW,
  today: TODAY,
  tidy: some.map((s) => ({ ...s, to: tidy(s.photos, NOW, new Set(s.keep)) })),
  likeness: ([[hill, hill], [hill, darker], [hill, moved], [hill, other], [hill, blue], [hill, flat]] as const).map(([a, b]) => ({ a, b, to: likeness(a, b) })),
  sharpness: { width: SW, height: SH, light: board, soft: pictures.map((p) => ({ name: p.name, by: p.soft, to: sharpness(soften(board, SW, SH, ...p.soft), SW, SH) })) },
  trips: journeys.map((j) => ({ ...j, to: trips(j.photos, TODAY, j.answered) })),
  kilometres: [[HOME, MUNNAR], [HOME, LISBON], [HOME, HOME]].map(([a, b]) => ({ a, b, to: kilometres(a!, b!) })),
};
const round = (v: unknown): unknown =>
  typeof v === "number" ? Math.round(v * 1e6) / 1e6 + 0 : Array.isArray(v) ? v.map(round) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)])) : v;
const of = (name: string) => samples.tidy.find((s) => s.name.startsWith(name))!.to;
const trip = (name: string) => samples.trips.find((s) => s.name.startsWith(name))!.to;

describe("contracts: tidying up", () => {
  it("means the same as in the samples of the two apps", () => {
    const now = round(samples);
    if (process.env.WRITE_SAMPLES) writeFileSync(file, `${JSON.stringify(now, null, 1).replace(/\[\n\s+(-?[\d.e-]+(?:,\n\s+-?[\d.e-]+)*)\n\s+\]/g, (_, s: string) => `[${s.replace(/\s+/g, "")}]`).replace(/\{\n\s+("key"[^{}[\]]*?)\n\s+\}/g, (_, s: string) => `{ ${s.replace(/\n\s+/g, " ")} }`)}\n`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(JSON.stringify(now)));
  });

  it("the best of several stays, and what is kept is never offered", () => {
    expect(of("copies: the original").copies).toEqual([{ best: "camera", others: ["sent"] }]);
    expect(of("copies: one that is kept").copies).toEqual([{ best: "album", others: ["a", "b"] }]);
    expect(of("copies: two that").copies).toEqual([]);
    expect(of("alike: what is blurry").alike).toEqual([{ best: "clear", others: ["clear too", "soft"] }]);
    expect(of("alike: only one").alike).toEqual([{ best: "clear", others: ["soft"] }]);
    expect(of("what somebody said")).toEqual({ copies: [], alike: [], screenshots: [], blurry: [] });
    for (const { photos, keep, to } of samples.tidy) {
      const offered = [...to.screenshots, ...to.blurry, ...[...to.copies, ...to.alike].flatMap((g) => g.others)];
      const all = [...offered, ...[...to.copies, ...to.alike].map((g) => g.best)];
      expect(new Set(all).size).toBe(all.length);
      expect(tidyCount(to)).toBe(offered.length);
      for (const k of offered) expect(photos.find((p) => p.key === k)!.kept || keep?.includes(k)).toBeFalsy();
    }
  });

  it("photos of the same thing within a minute are alike", () => {
    expect(of("alike: within").alike).toEqual([{ best: "2", others: ["1", "3"] }]);
    const [same, dark, near, not, another, none] = samples.likeness.map((l) => l.to);
    expect([same, dark! > 0.99, near! > 0.95, not! < 0.8, another, none]).toEqual([1, true, true, true, 0, 0]);
  });

  it("old screenshots and blurry photos", () => {
    expect(of("screenshots").screenshots).toEqual(["old", "older"]);
    expect(of("blurry").blurry).toEqual(["soft"]);
    const [sharp, little, soft, hand] = samples.sharpness.soft.map((s) => s.to!);
    expect(sharp).toBeGreaterThan(little!);
    expect(little).toBeGreaterThan(BLURRY);
    expect(soft).toBeLessThan(BLURRY);
    expect(hand).toBeLessThan(BLURRY);
    expect(sharpness(new Array<number>(160 * 96).fill(80), 160, 96)).toBeNull();
  });

  it("asks for a minute once a week at most, and only when there is something", () => {
    const much = { copies: [], alike: [], blurry: [], screenshots: Array.from({ length: 20 }, (_, i) => `${i}`) };
    expect(worthANudge(much, NOW, null)).toBe(true);
    expect(worthANudge(much, NOW, NOW - 6 * DAY)).toBe(false);
    expect(worthANudge(much, NOW, NOW - 7 * DAY)).toBe(true);
    expect(worthANudge({ ...much, screenshots: much.screenshots.slice(1) }, NOW, null)).toBe(false);
  });
});

describe("contracts: journeys", () => {
  it("a night away from home, once somebody is back", () => {
    const [t] = trip("two nights");
    expect([t!.town, t!.countries, t!.lastDay - t!.firstDay, t!.photos.length, t!.maybe.length]).toEqual(["Munnar", ["IN"], 2, 18, 2]);
    expect(trip("it was said no")).toEqual([]);
    expect(trip("a day out")).toEqual([]);
    expect(trip("still there")).toEqual([]);
    expect(trip("back, as").length).toBe(1);
    expect(trip("nobody knows")).toEqual([]);
    expect(trip("somebody moved")).toEqual([]);
  });
  it("where it was, and where one ends and the next begins", () => {
    const [second, first] = trip("two towns");
    expect([first!.town, first!.countries, first!.photos.length]).toEqual([null, ["PT"], 22]);
    expect(second!.town).toBe("Munnar");
  });
});

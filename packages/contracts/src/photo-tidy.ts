// What can be tidied away among somebody's photos, and which of them are a
// journey (pixelroll-on-the-phone design §1 and §2). Rules only: whoever uses
// them has found out what they ask for, on the phone or from what the library
// knows. The iPhone app, the Android app and the website answer the same, and
// `packages/contracts/photo-tidy/samples.json`, which is made from this file,
// is what all three are tested with.

const DAY = 86_400_000;

export interface TidyPhoto {
  key: string;
  takenAt: number;
  width: number;
  height: number;
  bytes: number;
  /** Null: nobody reckoned it, or only the size is known. */
  checksum?: string | null;
  small?: SmallPicture | null;
  /** See sharpness(). Null: not looked at, or there is nothing in it to tell by. */
  sharp?: number | null;
  video?: boolean;
  screenshot?: boolean;
  /** It came from somebody, as in a message. */
  received?: boolean;
  /** Favourite, edited, shared, locked or in an album: it is never offered. */
  kept?: boolean;
}

/** The same photo several times. The best one stays. */
export interface TidyGroup {
  best: string;
  others: string[];
}
export interface Tidy {
  copies: TidyGroup[];
  alike: TidyGroup[];
  screenshots: string[];
  blurry: string[];
}

// Alike

/** 16 × 16 lightnesses from 0 to 255, row by row, and the colour of all of it. */
export interface SmallPicture {
  light: ArrayLike<number>;
  colour: readonly [number, number, number];
}
export const SMALL_SIDE = 16;

/** How alike two small pictures are, 1 for the same; a darker one of the same is as alike. 0 where one is all of one colour: then nobody can tell. */
export function likeness(a: SmallPicture, b: SmallPicture): number {
  const n = SMALL_SIDE * SMALL_SIDE;
  if (a.light.length !== n || b.light.length !== n) return 0;
  let [ma, mb] = [0, 0];
  for (let i = 0; i < n; i++) (ma += a.light[i]!), (mb += b.light[i]!);
  ma /= n;
  mb /= n;
  let [ab, aa, bb] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const [x, y] = [a.light[i]! - ma, b.light[i]! - mb];
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  if (aa / n < 25 || bb / n < 25) return 0;
  // Another colour is another photo, however alike in light and dark. What both have more or less of is the light.
  const lean = (p: SmallPicture) => { const m = Math.max(1, (p.colour[0] + p.colour[1] + p.colour[2]) / 3); return p.colour.map((c) => c / m); };
  const [ca, cb] = [lean(a), lean(b)];
  if (Math.max(...ca.map((c, i) => Math.abs(c - cb[i]!))) > 0.2) return 0;
  return ab / Math.sqrt(aa * bb);
}
export const ALIKE = 0.95;
const ALIKE_WITHIN = 60_000;

// Blurry

const TILE = 64;
const REACH = 4;

/**
 * How sharp the sharpest part of a photo is, from 0 to 1, or null where nothing
 * in it has an edge. `light`: its lightnesses from 0 to 255, row by row, the
 * longer side 512 points. Each part is made softer, and how much that takes
 * from it says how sharp it was: what was soft already loses little.
 */
export function sharpness(light: ArrayLike<number>, width: number, height: number): number | null {
  let best: number | null = null;
  for (let top = 0; top + TILE / 2 <= height; top += TILE)
    for (let left = 0; left + TILE / 2 <= width; left += TILE) {
      const [w, h] = [Math.min(TILE, width - left), Math.min(TILE, height - top)];
      const at = (x: number, y: number) => light[(top + y) * width + left + x]!;
      let [sum, squares] = [0, 0];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) (sum += at(x, y)), (squares += at(x, y) ** 2);
      const n = w * h;
      if (squares / n - (sum / n) ** 2 < 100) continue;
      const lost = (long: number, rows: number, p: (i: number, row: number) => number): { had: number; lost: number } => {
        let [had, gone] = [0, 0];
        for (let row = 0; row < rows; row++) {
          const soft = (i: number) => {
            let s = 0;
            for (let k = -REACH; k <= REACH; k++) s += p(Math.min(long - 1, Math.max(0, i + k)), row);
            return s / (2 * REACH + 1);
          };
          let before = soft(0);
          for (let i = 1; i < long; i++) {
            const d = Math.abs(p(i, row) - p(i - 1, row));
            const now = soft(i);
            had += d;
            gone += Math.max(0, d - Math.abs(now - before));
            before = now;
          }
        }
        return { had: had / (rows * (long - 1)), lost: gone / (rows * (long - 1)) };
      };
      // A way in which nothing changes, as along stripes, says nothing. A hand that moved makes it soft in one way only.
      const ways = [lost(w, h, at), lost(h, w, (i, row) => at(row, i))].filter((v) => v.had >= 1);
      if (ways.length === 0) continue;
      const sharp = Math.min(...ways.map((v) => v.lost / v.had));
      if (best === null || sharp > best) best = sharp;
    }
  return best;
}
/** Under this it is offered as blurry. */
export const BLURRY = 0.35;

// What is offered

const SCREENSHOT_AFTER = 30 * DAY;

/** The one that stays comes first: one that is kept, the original before one that somebody sent, the larger, the older. */
function better(a: TidyPhoto, b: TidyPhoto): number {
  return (
    Number(b.kept ?? false) - Number(a.kept ?? false) ||
    Number(a.received ?? false) - Number(b.received ?? false) ||
    b.width * b.height - a.width * a.height ||
    b.bytes - a.bytes ||
    a.takenAt - b.takenAt ||
    (a.key < b.key ? -1 : 1)
  );
}
const group = (all: TidyPhoto[]): TidyGroup | null => {
  const [best, ...rest] = [...all].sort(better);
  const others = rest.filter((p) => !p.kept).map((p) => p.key);
  return others.length ? { best: best!.key, others } : null;
};

/** `keep`: what somebody said to keep, by key; it is not asked about again. Each photo is in one place at most, and the newest come first. */
export function tidy(photos: readonly TidyPhoto[], now: number, keep: ReadonlySet<string> = new Set()): Tidy {
  const all = photos.map((p) => (keep.has(p.key) ? { ...p, kept: true } : p)).sort((a, b) => b.takenAt - a.takenAt || (a.key < b.key ? -1 : 1));
  const taken = new Set<string>();
  const take = (g: TidyGroup): TidyGroup => (taken.add(g.best), g.others.forEach((k) => taken.add(k)), g);
  const out: Tidy = { copies: [], alike: [], screenshots: [], blurry: [] };

  const same = new Map<string, TidyPhoto[]>();
  for (const p of all) if (p.checksum) same.set(`${p.bytes}:${p.checksum}`, [...(same.get(`${p.bytes}:${p.checksum}`) ?? []), p]);
  for (const some of same.values()) {
    const g = some.length > 1 ? group(some) : null;
    if (g) out.copies.push(take(g));
  }

  const runs: TidyPhoto[][] = [];
  for (const p of all) {
    if (taken.has(p.key) || p.video || p.screenshot || !p.small) continue;
    const run = runs.at(-1);
    // Alike to the first of them, so that a slow turn does not end somewhere else.
    if (run && run.at(-1)!.takenAt - p.takenAt <= ALIKE_WITHIN && likeness(run[0]!.small!, p.small) >= ALIKE) run.push(p);
    else runs.push([p]);
  }
  for (const some of runs) {
    // What is blurry among them is not the best one.
    const clear = some.filter((p) => p.kept || p.sharp == null || p.sharp >= BLURRY);
    const g = some.length > 1 ? group(clear.length ? clear : some) : null;
    const rest = clear.length ? some.filter((p) => !clear.includes(p)).map((p) => p.key) : [];
    if (g) out.alike.push(take({ best: g.best, others: [...g.others, ...rest] }));
    else if (some.length > 1 && rest.length) out.alike.push(take({ best: [...clear].sort(better)[0]!.key, others: rest }));
  }

  for (const p of all) {
    if (taken.has(p.key) || p.kept || p.video) continue;
    if (p.screenshot) { if (now - p.takenAt >= SCREENSHOT_AFTER) out.screenshots.push(p.key); }
    else if (p.sharp != null && p.sharp < BLURRY) out.blurry.push(p.key);
  }
  return out;
}
/** How many photos there are to look through: those that stay are not counted. */
export const tidyCount = (t: Tidy): number => t.screenshots.length + t.blurry.length + [...t.copies, ...t.alike].reduce((n, g) => n + g.others.length, 0);

/** Once a week at most, and only where it is worth a minute of somebody's time. */
export const worthANudge = (t: Tidy, now: number, last: number | null): boolean => tidyCount(t) >= 20 && (last === null || now - last >= 7 * DAY);

// Journeys

export interface TripPhoto {
  key: string;
  takenAt: number;
  /** Days since 1970 by the clock where it was taken. */
  day: number;
  place?: { lat: number; lon: number } | null;
  town?: string | null;
  country?: string | null;
  screenshot?: boolean;
}
export interface Trip {
  firstDay: number;
  lastDay: number;
  /** Newest first. */
  photos: string[];
  /** Taken meanwhile, and nobody knows where. */
  maybe: string[];
  /** The town that at least half of them are of; else where: one country, or the two with most. */
  town: string | null;
  countries: string[];
}

const EARTH = 6371;
export function kilometres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}
const AWAY = 50;
const FEWEST = 15;
const HALF_A_YEAR = 182;
const CELL = 0.25;

/**
 * Where somebody lives, as most days say it: people move, so it is asked for a
 * time. Null where too few days are known. It is worked out where it is needed
 * and kept nowhere.
 */
function homes(photos: readonly TripPhoto[]): (day: number) => { lat: number; lon: number } | null {
  // One place a day in each cell of about 25 km, the first there.
  const cells = new Map<string, { row: number; column: number; days: Map<number, { lat: number; lon: number }> }>();
  const cellOf = (p: { lat: number; lon: number }) => {
    const row = Math.floor(p.lat / CELL);
    // Towards the poles there is less between two of longitude.
    return { row, column: Math.floor((p.lon * Math.max(0.1, Math.cos((row * CELL * Math.PI) / 180))) / CELL) };
  };
  for (const p of photos) {
    if (!p.place) continue;
    const { row, column } = cellOf(p.place);
    const c = cells.get(`${row}:${column}`) ?? { row, column, days: new Map() };
    cells.set(`${row}:${column}`, c);
    if (!c.days.has(p.day)) c.days.set(p.day, p.place);
  }
  const known = new Map<number, { lat: number; lon: number } | null>();
  return (day) => {
    // Asked for each thirty days, not for each photo.
    const time = Math.floor(day / 30);
    if (known.has(time)) return known.get(time)!;
    const [from, to] = [time * 30 + 15 - HALF_A_YEAR, time * 30 + 15 + HALF_A_YEAR];
    const near = (c: { days: Map<number, unknown> }) => [...c.days.keys()].filter((d) => d >= from && d <= to);
    let best: { days: number; own: number; at: { lat: number; lon: number }; id: string } | null = null;
    for (const [id, c] of cells) {
      const own = near(c);
      if (own.length === 0) continue;
      // A home at the edge of its cell is in the next one on some days.
      const all = new Set(own);
      for (let r = -1; r <= 1; r++) for (let k = -1; k <= 1; k++) { const n = (r || k) && cells.get(`${c.row + r}:${c.column + k}`); if (n) for (const d of near(n)) all.add(d); }
      if (best && (all.size < best.days || (all.size === best.days && (own.length < best.own || (own.length === best.own && id > best.id))))) continue;
      const places = own.map((d) => c.days.get(d)!);
      best = { days: all.size, own: own.length, id, at: { lat: places.reduce((n, p) => n + p.lat, 0) / places.length, lon: places.reduce((n, p) => n + p.lon, 0) / places.length } };
    }
    const home = best && best.days >= 5 ? best.at : null;
    known.set(time, home);
    return home;
  };
}

const most = (names: readonly (string | null | undefined)[]): [string, number][] => {
  const n = new Map<string, number>();
  for (const s of names) if (s) n.set(s, (n.get(s) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
};

/** Journeys somebody is back from, the newest first. `today`: a day as in TripPhoto. `answered`: days of those that were said yes or no to. */
export function trips(photos: readonly TripPhoto[], today: number, answered: readonly { firstDay: number; lastDay: number }[] = []): Trip[] {
  const all = photos.filter((p) => !p.screenshot).sort((a, b) => a.takenAt - b.takenAt || (a.key < b.key ? -1 : 1));
  const placed = all.filter((p) => p.place);
  const home = homes(placed);
  const out: Trip[] = [];
  let now: TripPhoto[] = [];
  const close = () => {
    const some = now;
    now = [];
    if (some.length < FEWEST) return;
    const [first, last] = [some[0]!, some.at(-1)!];
    const [firstDay, lastDay] = [Math.min(...some.map((p) => p.day)), Math.max(...some.map((p) => p.day))];
    // Not a night away, or somewhere somebody lived for a while.
    if (lastDay <= firstDay || lastDay - firstDay > 60) return;
    if (answered.some((a) => a.firstDay <= lastDay && a.lastDay >= firstDay)) return;
    const [town] = most(some.map((p) => p.town));
    const countries = most(some.map((p) => p.country)).slice(0, 2).map(([c]) => c);
    out.push({
      firstDay, lastDay, photos: some.map((p) => p.key).reverse(), town: town && town[1] * 2 >= some.length ? town[0] : null, countries,
      maybe: all.filter((p) => !p.place && p.takenAt >= first.takenAt && p.takenAt <= last.takenAt).map((p) => p.key).reverse(),
    });
  };
  for (const p of placed) {
    const at = home(p.day);
    if (!at || kilometres(at, p.place!) <= AWAY) { close(); continue; }
    // Nothing for days, and then somewhere far again: that is another journey.
    if (now.length && p.day - now.at(-1)!.day > 4) close();
    now.push(p);
  }
  // Still there, as far as anybody knows.
  if (now.length && today - now.at(-1)!.day < 3) now = [];
  close();
  return out.reverse();
}

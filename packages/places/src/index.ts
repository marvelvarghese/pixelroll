import { DATA, TOWNS } from "./data.js";

// The nearest town to where a photo was taken, without asking anyone: a
// photo's place never leaves PixelRoll. From GeoNames (CC BY 4.0; NOTICE).

export interface Place {
  city: string;
  /** The state, province or region; null where the country has none we know. */
  state: string | null;
  /** ISO 3166-1 alpha-2, e.g. "NP". */
  country: string;
}

interface Table {
  lat: Int16Array;
  lon: Int16Array;
  region: Uint16Array;
  /** How far the town goes from its middle, in tenths of a kilometre. */
  reach: Uint8Array;
  regions: string[];
  names: string[];
}

let table: Promise<Table> | null = null;

async function load(): Promise<Table> {
  const packed = Uint8Array.from(atob(DATA), (c) => c.charCodeAt(0));
  const raw = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
  const column = TOWNS * 2;
  const text = new Uint8Array(raw, column * 3 + TOWNS);
  const cut = text.indexOf(0);
  const decoder = new TextDecoder();
  return {
    lat: new Int16Array(raw, 0, TOWNS),
    lon: new Int16Array(raw, column, TOWNS),
    region: new Uint16Array(raw, column * 2, TOWNS),
    reach: new Uint8Array(raw, column * 3, TOWNS),
    regions: decoder.decode(text.subarray(0, cut)).split("\n"),
    names: decoder.decode(text.subarray(cut + 1)).split("\n"),
  };
}

/** Farther than this from any town, a photo has no place: the sea, a desert, a flight. */
const MAX_KM = 50;
const KM_PER_DEGREE = 111.2;

const land = (t: Table, i: number): string => t.regions[t.region[i]!]!.slice(0, 2);

export async function nearestPlace(lat: number, lon: number): Promise<Place | null> {
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  const t = await (table ??= load());
  const [y, x] = [lat * 100, lon * 100];
  const band = (MAX_KM / KM_PER_DEGREE) * 100;
  const squeeze = Math.cos((lat * Math.PI) / 180);
  // Sorted by latitude: only the towns in the band around the point are looked at.
  let [from, to] = [0, TOWNS];
  while (from < to) {
    const mid = (from + to) >> 1;
    if (t.lat[mid]! < y - band) from = mid + 1;
    else to = mid;
  }
  const near: { i: number; km: number; reach: number }[] = [];
  let nearest = -1;
  for (let i = from; i < TOWNS && t.lat[i]! <= y + band; i++) {
    let dx = Math.abs(t.lon[i]! - x);
    if (dx > 18_000) dx = 36_000 - dx; // across the date line
    const km = (Math.hypot(t.lat[i]! - y, dx * squeeze) / 100) * KM_PER_DEGREE;
    if (km > MAX_KM) continue;
    near.push({ i, km, reach: t.reach[i]! / 10 });
    if (nearest < 0 || km < near[nearest]!.km) nearest = near.length - 1;
  }
  if (nearest < 0) return null;
  // The nearest town, unless the photo is as good as inside a far larger one:
  // a harbour is the city's, not the village's across the water.
  const first = near[nearest]!;
  let best = first;
  for (const n of near) {
    if (n.reach >= 3 * first.reach && n.km - n.reach < best.km - best.reach && land(t, n.i) === land(t, first.i)) best = n;
  }
  const [country, state] = t.regions[t.region[best.i]!]!.split("\t") as [string, string];
  return { city: t.names[best.i]!, state: state || null, country };
}

/** A country's English name, from its code. */
const NAMES = new Intl.DisplayNames(["en"], { type: "region", fallback: "code" });
export function countryName(code: string): string {
  try {
    return NAMES.of(code) ?? code;
  } catch {
    return code;
  }
}

/** And its code, from its name; null for no country of that name. */
let codes: Map<string, string> | null = null;
export function countryCode(name: string): string | null {
  if (!codes) {
    codes = new Map();
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const a of letters) for (const b of letters) {
      const n = countryName(a + b);
      if (n !== a + b && !codes.has(n.toLowerCase())) codes.set(n.toLowerCase(), a + b);
    }
  }
  return codes.get(name.trim().toLowerCase()) ?? null;
}

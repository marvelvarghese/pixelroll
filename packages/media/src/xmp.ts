import { offsetMinutes, validGps, wallClock } from "./exif.js";
import type { MediaMetadata } from "./types.js";

// XMP: an XML packet editors and phones add. We need a dozen properties of it,
// written either as attributes (`xmp:Rating="4"`) or as elements, so this
// looks them up by name instead of parsing XML.

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{2,4}));/gi, (all, dec: string, hex: string, name: string) => {
    if (name) return ENTITY[name] ?? all;
    const n = dec ? Number(dec) : parseInt(hex, 16);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });

export class Xmp {
  constructor(private readonly xml: string) {}

  /** A simple property, e.g. `get("xmp:Rating")`. */
  get(name: string): string | undefined {
    const attr = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(this.xml);
    if (attr) return decode(attr[1] ?? attr[2] ?? "").trim() || undefined;
    const el = this.element(name);
    return el === undefined || el.includes("<") ? undefined : decode(el).trim() || undefined;
  }

  private element(name: string): string | undefined {
    const open = new RegExp(`<${name}(?:\\s[^>]*)?>`).exec(this.xml);
    if (!open) return undefined;
    const from = open.index + open[0].length;
    const to = this.xml.indexOf(`</${name}>`, from);
    return to < 0 ? undefined : this.xml.slice(from, to);
  }

  /** The items of an rdf:Bag, rdf:Seq or rdf:Alt. */
  list(name: string): string[] {
    const body = this.element(name) ?? "";
    return [...body.matchAll(/<rdf:li(?:\s[^>]*)?>([^<]*)<\/rdf:li>/g)].map((m) => decode(m[1]!).trim()).filter(Boolean);
  }

  /** Attributes of each `Container:Item`: what a motion photo's file is made of. */
  containerItems(): { semantic: string; length: number; padding: number }[] {
    return [...this.xml.matchAll(/<(?:G?Container):Item\s([^>]*)>/g)].map((m) => {
      const a = (k: string) => new RegExp(`Item:${k}\\s*=\\s*["']([^"']*)["']`).exec(m[1]!)?.[1] ?? "";
      return { semantic: a("Semantic"), length: Number(a("Length")) || 0, padding: Number(a("Padding")) || 0 };
    });
  }
}

/** "26,34.951N" or "26,34,57N" → degrees. */
function xmpDegrees(s: string | undefined): number {
  const m = s ? /^(\d+),(\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?))?([NSEW])$/.exec(s) : null;
  if (!m) return NaN;
  const deg = Number(m[1]) + Number(m[2]) / 60 + Number(m[3] ?? 0) / 3600;
  return m[4] === "S" || m[4] === "W" ? -deg : deg;
}

/** Fills in what EXIF left out. A person's rating, title and words are XMP's first. */
export function applyXmp(out: MediaMetadata, x: Xmp): void {
  const rating = Number(x.get("xmp:Rating") ?? NaN);
  if (rating === -1 || (rating >= 1 && rating <= 5)) out.rating = Math.round(rating);
  const title = x.list("dc:title")[0];
  if (title) out.title = title.slice(0, 1000);
  const description = x.list("dc:description")[0];
  if (description) out.description = description.slice(0, 5000);
  const words = x.list("lr:hierarchicalSubject").map((w) => w.replaceAll("|", "/"));
  // A hierarchy's words are in dc:subject too, on their own.
  const inTree = new Set(words.flatMap((w) => w.split("/")));
  const keywords = [...new Set([...words, ...x.list("dc:subject").filter((w) => !inTree.has(w))])].slice(0, 200);
  if (keywords.length) out.keywords = keywords;
  const projection = x.get("GPano:ProjectionType");
  if (projection) out.projectionType = projection.toUpperCase();
  if (!out.dateTimeOriginal) {
    const written = x.get("exif:DateTimeOriginal") ?? x.get("photoshop:DateCreated") ?? x.get("xmp:CreateDate");
    const local = wallClock(written);
    if (local) {
      out.dateTimeOriginal = local;
      const zone = /(Z|[+-]\d{2}:\d{2})$/.exec(written!)?.[1];
      const offset = zone === "Z" ? "+00:00" : zone;
      if (offset && offsetMinutes(offset) !== null) out.offsetTimeOriginal = offset;
    }
  }
  if (!out.gps) {
    const gps = validGps(xmpDegrees(x.get("exif:GPSLatitude")), xmpDegrees(x.get("exif:GPSLongitude")));
    if (gps) out.gps = gps;
  }
  for (const [key, name] of [["make", "tiff:Make"], ["model", "tiff:Model"], ["lensModel", "aux:Lens"]] as const) {
    const v = out[key] ? undefined : x.get(name);
    if (v) out[key] = v;
  }
}

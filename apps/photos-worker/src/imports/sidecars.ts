// Which of a Takeout's files says what about which (PXM-4). Google writes a
// JSON file for each photo, beside it, under a name made from the photo's and
// then cut to 46 characters, in more ways than it has written down:
//
//   IMG_1.jpg            IMG_1.jpg.json
//   IMG_1.jpg            IMG_1.jpg.supplemental-metadata.json     (since 2024)
//   a_long_name….jpg     a_long_name….jpg.supplemen.json          (cut anywhere)
//   a_longer_name….jpg   a_longer_na.json                         (the photo's own name cut too)
//   IMG_1(2).jpg         IMG_1.jpg(2).json, IMG_1.jpg.supplemental-metadata(2).json
//   IMG_1-edited.jpg     the sidecar of IMG_1.jpg, in the account's language
//   IMG_1.MP4            the sidecar of IMG_1.HEIC, for a live photo
//   IMG_1.jpg            IMG_1.json                               (older exports)

const TAG = ".supplemental-metadata";
/** A sidecar shorter than this was not cut. The limit is 46; how it is counted differs with the script. */
const CUT = 40;
/** "-edited" as Google writes it in its languages. */
const EDITED = ["edited", "effects", "smile", "mix", "bearbeitet", "modifié", "modifie", "editado", "editada", "modificato", "modificata", "bewerkt", "redigerad", "redigeret", "redigert", "muokattu", "edytowane", "upraveno", "upravené", "szerkesztve", "editat", "düzenlendi", "изменено", "змінено", "編集済み", "已修改", "已編輯", "수정됨"];
const EDITED_RE = new RegExp(`-(?:${EDITED.join("|")})$`, "iu");

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** `name(2).ext` → its base, its number and its extension. */
function split(name: string): { base: string; n: string; ext: string } {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const m = stem.match(/^(.+)(\(\d+\))$/);
  return m ? { base: m[1]!, n: m[2]!, ext } : { base: stem, n: "", ext };
}

/** A sidecar's name without `.json`: what it is for, and its number. */
function sidecar(json: string): { of: string; n: string } {
  const stem = json.replace(/\.json$/i, "");
  const m = stem.match(/^(.+)(\(\d+\))$/);
  return m ? { of: m[1]!, n: m[2]! } : { of: stem, n: "" };
}

/** What the sidecar of `base``ext` may be called, the surest first. */
function* namesFor(base: string, ext: string): Generator<string> {
  const name = base + ext;
  yield name;
  // The tag, whole or cut.
  for (let i = TAG.length; i > 0; i--) yield name + TAG.slice(0, i);
  // The name itself cut: only one that is long enough to have been.
  for (let i = name.length - 1; i > 0 && bytes(name.slice(0, i)) >= CUT; i--) yield name.slice(0, i);
  yield base;
}

/** For each file of one folder, the sidecar that is about it. */
export function pairSidecars(media: string[], jsons: string[]): Map<string, string> {
  const by = new Map<string, string>();
  for (const json of jsons) {
    const { of, n } = sidecar(json);
    by.set(`${n}/${of}`, json);
  }
  const find = (base: string, n: string, ext: string): string | undefined => {
    for (const of of namesFor(base, ext)) {
      const json = by.get(`${n}/${of}`);
      if (json) return json;
    }
    return undefined;
  };
  const out = new Map<string, string>();
  const stills = new Map<string, string>();
  for (const m of media) {
    const { base, n, ext } = split(m);
    const own = find(base, n, ext) ?? (n ? find(`${base}${n}`, "", ext) : undefined);
    if (own) {
      out.set(m, own);
      if (!VIDEO_RE.test(ext)) stills.set(`${base}${n}`.toLowerCase(), own);
    }
  }
  for (const m of media) {
    if (out.has(m)) continue;
    const { base, n, ext } = split(m);
    const plain = base.replace(EDITED_RE, "");
    // A name too long for "-edited" has it cut: "…-edi.jpg".
    const cut = plain === base && bytes(m) >= CUT ? base.replace(/-(?:e|ed|edi|edit|edite)$/i, "") : plain;
    const other = cut !== base ? (find(cut, n, ext) ?? stills.get(`${cut}${n}`.toLowerCase())) : undefined;
    const still = other ?? (VIDEO_RE.test(ext) ? stills.get(`${base}${n}`.toLowerCase()) : undefined);
    if (still) out.set(m, still);
  }
  return out;
}

const VIDEO_RE = /^\.(mp4|mov|mp|m4v)$/i;

/** The moving halves of live photos in one folder: video by still. A still in a common format, and a video of the same name. */
export function pairClips(media: string[]): Map<string, string> {
  const videos = new Map(media.filter((m) => VIDEO_RE.test(split(m).ext)).map((m) => [m.slice(0, m.lastIndexOf(".")).toLowerCase(), m]));
  const out = new Map<string, string>();
  for (const m of media) {
    const { ext } = split(m);
    if (!/^\.(heic|heif|jpg|jpeg|png)$/i.test(ext)) continue;
    const stem = m.slice(0, m.lastIndexOf(".")).toLowerCase();
    // Google's own motion photos: "PXL_1.MP.jpg" beside "PXL_1.MP".
    const clip = videos.get(stem) ?? (stem.endsWith(".mp") ? videos.get(stem.slice(0, -3)) : undefined);
    if (clip) out.set(m, clip);
  }
  return out;
}

export interface Sidecar {
  title?: string;
  description?: string;
  takenAt?: number;
  place?: { lat: number; lon: number };
  people: string[];
  favourite: boolean;
  archived: boolean;
  trashed: boolean;
  locked: boolean;
}

const text = (v: unknown, most: number): string | undefined => (typeof v === "string" && v.trim() ? [...v.trim()].slice(0, most).join("") : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** What a sidecar says; null when it is none, or broken. */
export function readSidecar(json: string): Sidecar | null {
  let j: Record<string, unknown>;
  try {
    j = obj(JSON.parse(json.replace(/^\ufeff/, "")));
  } catch {
    return null;
  }
  const seconds = obj(j.photoTakenTime).timestamp;
  const taken = typeof seconds === "string" && /^-?\d{1,11}$/.test(seconds) ? Number(seconds) * 1000 : typeof seconds === "number" ? seconds * 1000 : undefined;
  if (Object.keys(j).length === 0) return null;
  // Zeros are how it says that there is no place.
  const place = [j.geoData, j.geoDataExif].map(obj).map((g) => ({ lat: Number(g.latitude), lon: Number(g.longitude) })).find((p) => Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 && (p.lat !== 0 || p.lon !== 0));
  const title = text(j.title, 1000);
  const description = text(j.description, 5000);
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(taken !== undefined ? { takenAt: taken } : {}),
    ...(place ? { place } : {}),
    people: (Array.isArray(j.people) ? j.people : []).map((p) => text(obj(p).name, 200)).filter((n) => n !== undefined).slice(0, 50),
    favourite: j.favorited === true,
    archived: j.archived === true,
    trashed: j.trashed === true,
    locked: j.inLockedFolder === true,
  };
}

/** An album's own JSON: one with a title and nothing that a photo has. Null when it is not that. */
export function readAlbum(json: string): { name: string; description: string } | null {
  try {
    const j = obj(JSON.parse(json.replace(/^\ufeff/, "")));
    const name = text(j.title, 500);
    return name && j.photoTakenTime === undefined && j.url === undefined && j.imageViews === undefined ? { name, description: text(j.description, 5000) ?? "" } : null;
  } catch {
    return null;
  }
}

/** Folders every export has, which are no album: one for each year, in many languages. */
const YEAR_RE = /^(?:photos from|fotos von|photos de|photos du|photos datant de|fotos de|fotos del|fotos desde|foto del|foto da|foto dal|foto's van|foto's uit|foton från|foton fra|billeder fra|bilder fra|zdjęcia z|fotky z|fotografie z|kuvat ajalta|fotos fra|fotografii din|фото за|фотографии за|фото з) \d{4}$|^\d{4}\s?(?:年の写真|年的照片|년의 사진)|^photos from \d{4}$/iu;
const HOLDS_RE = /^(?:trash|bin|papierkorb|corbeille|papelera|cestino|prullenbak|archive|archiv|archivio|archivo|archives|locked folder|gesperrter ordner|dossier verrouillé|carpeta privada|failed videos)$/iu;
export const isAlbumFolder = (name: string): boolean => !YEAR_RE.test(name.trim()) && !HOLDS_RE.test(name.trim());
/** The folder of locked photos, for an export whose sidecars do not say so. */
export const isLockedFolder = (name: string): boolean => /^(?:locked folder|gesperrter ordner|dossier verrouillé|carpeta privada)$/iu.test(name.trim());

/** A date from a name such as IMG_20190302_080000.jpg or "WhatsApp Image 2019-03-02 at 08.00.00.jpeg". */
export function dateInName(name: string): number | undefined {
  const m = name.match(/(?:^|\D)((?:19|20)\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[-_. ]|at)*(?:([01]\d|2[0-3])[-_.:]?([0-5]\d)[-_.:]?([0-5]\d))?(?=\D|\d{3}(?:\D|$)|$)/);
  if (!m) return undefined;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 12), Number(m[5] ?? 0), Number(m[6] ?? 0));
  // The 31st of February is a number that looks like a date.
  return new Date(t).getUTCDate() === Number(m[3]) ? t : undefined;
}

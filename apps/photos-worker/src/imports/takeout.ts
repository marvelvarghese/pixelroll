import { rangedSource, typeOf } from "@saas/media";
import { fileIndex } from "@saas/photos-db";
import type { AssetRow } from "../assets.js";
import { OURS_RE } from "../storage-names.js";
import { lookAtFiles, readFirst, StorageCallError } from "../storage-client.js";
import { clipFor } from "../store-asset.js";
import { crc32 } from "../zip.js";
import { bring, LIMITS, takeSome, type Detail, type Did, type Remote } from "./bring.js";
import { mayRead, type FolderSource } from "./folder.js";
import { settle } from "./items.js";
import { SourceError, type ItemRow, type Job, type Outcome, type Source } from "./job.js";
import { dateInName, isAlbumFolder, isLockedFolder, pairClips, pairSidecars, readAlbum, readSidecar } from "./sidecars.js";
import { DamagedError, directoryOf, entriesAt, unpack, unpackSmall, type Entry, type Range } from "./zip-read.js";

// A Google Takeout (import design §4; PXM-4): the ZIPs of an export, in a folder
// on a connection, read where they are, by range, and never unpacked anywhere.
//
//   zips   the lists of files in all of them, as rows
//   pair   a folder at a time, whichever ZIPs it is spread over: photos with
//          their sidecars and albums, as items
//   take   a photo with what its sidecar says, straight from its ZIP
//
// The names in a ZIP are only looked at, never used as a place to write to.

interface Zip {
  ref: string;
  name: string;
  size: number;
}

interface FileRow {
  dir: string;
  name: string;
  zip: number;
  at: number;
  packed: number;
  size: number;
  method: number;
  crc: number;
}
/** A file in one of the ZIPs, as an item keeps it. */
type Packed = Pick<FileRow, "zip" | "at" | "packed" | "size" | "method" | "crc">;

interface TakeoutDetail extends Detail {
  file: Packed;
  side?: Packed;
  /** The sidecar was read, and what it says is here. */
  read?: true;
  /** The video Google took out of a motion photo: only wanted when the photo has none in it. */
  spare?: { name: string; file: Packed };
}

interface Look {
  other?: number;
  asked?: boolean;
  /** Which ZIPs there are is written down, with the import. */
  listed?: boolean;
  /** The ZIP that is being listed, and where in its list. */
  zip?: number;
  from?: number;
  /** The folder that was paired last. */
  dir?: string;
  pairing?: boolean;
}

const LOOK_AGAIN_MS = 15_000;
const ZIPS = 500;
const CALLS = 6;
const ROWS = 400;
/** Files of one folder that are paired at once: a year of photos and its sidecars. */
const FOLDER = 60_000;
const SIDECAR = 1024 * 1024;
const PRODUCT_RE = /^google[\s_-]?(?:photos?|fotos?|foto's|фото|フォト|相册|相簿|포토|zdjęcia|fotky|фотографии|fotoğraflar|valokuvat)/iu;
const MOTION_RE = /\.mp$/i;

const sourceOf = (j: Job): FolderSource => JSON.parse(j.row.source) as FolderSource;
/** The ZIPs, in the order that files name them by. */
const zipsOf = (j: Job): Zip[] => (JSON.parse(j.row.options) as { zips?: Zip[] }).zips ?? [];

export const takeout: Source = async (j) => (await mayRead(j)) ?? { find: () => find(j), take: () => take(j) };

/** Reads a ZIP by range. A storage that does not answer is a source that does not. */
function rangeOf(j: Job, ref: string): Range {
  const { env, ctx, requestId } = j.o;
  const replicas = [{ connectionId: sourceOf(j).connectionId, path: ref }];
  return async (offset, length) => {
    if (length <= 0) return new Blob([]).stream() as ReadableStream<Uint8Array>;
    try {
      const res = await readFirst(env.STORAGE_HUB_WORKER!, ctx.tenantId, { replicas }, requestId, "background", { offset, length });
      return (res.body ?? new Blob([]).stream()) as ReadableStream<Uint8Array>;
    } catch (err) {
      throw err instanceof StorageCallError ? new SourceError("unavailable") : err;
    }
  };
}
const bytesOf = async (s: ReadableStream<Uint8Array>): Promise<Uint8Array> => {
  try {
    return new Uint8Array(await new Response(s).arrayBuffer());
  } catch {
    throw new SourceError("unavailable");
  }
};

async function find(j: Job): Promise<Outcome> {
  const { o, row: r } = j;
  const at = j.cursor as Look;
  const { connectionId, folder } = sourceOf(j);
  if (!at.listed) {
    const look = await lookAtFiles(o.env.STORAGE_HUB_WORKER!, o.ctx.tenantId, connectionId, r.created_at, at.asked !== true, o.requestId);
    at.asked = true;
    if (!look.ready) return { next: "wait", ms: LOOK_AGAIN_MS, ...(look.error ? { problem: "storage_unavailable" as const } : { progress: true }) };
    await o.s.update("photos_import", { id: r.id, run: r.run }, { options: JSON.stringify({ zips: await archives(j, connectionId, folder) }) });
    at.listed = true;
    return { next: "more" };
  }
  for (let call = 0; call < CALLS; call++) {
    if (!at.pairing) {
      const zip = zipsOf(j)[at.zip ?? 0];
      if (!zip) at.pairing = true;
      else await list(j, at, zip);
    } else if (!(await pair(j, at))) {
      await o.s.delete("photos_import_file", { import_id: r.id });
      return { next: "done" };
    }
  }
  return { next: "more" };
}

/** The ZIPs in the folder; a Takeout packed in another way is listed as left out. */
async function archives(j: Job, connectionId: string, folder: string): Promise<Zip[]> {
  const { o } = j;
  const zips: Zip[] = [];
  let after: { name: string; ref: string } | null = null;
  for (;;) {
    const files = await fileIndex(o.env, o.ctx, connectionId).under(folder, after, 1000);
    for (const f of files) {
      if (OURS_RE.test(f.name)) continue;
      if (/\.zip$/i.test(f.name) && zips.length < ZIPS) zips.push({ ref: f.ref, name: f.name.slice(0, 300), size: f.sizeBytes });
      else if (/\.(tgz|tar\.gz|zip)$/i.test(f.name)) await leaveOut(j, f.ref, f.name, f.sizeBytes, "unsupported_type");
    }
    const last = files.at(-1);
    if (files.length < 1000 || !last) break;
    after = { name: last.name, ref: last.ref };
  }
  return zips;
}

async function leaveOut(j: Job, ref: string, name: string, size: number, reason: "unsupported_type" | "damaged" | "not_takeout"): Promise<void> {
  await j.o.s.atomically([j.o.s.insertManyStatement("photos_import_item", [{ import_id: j.row.id, ref: `zip:${ref}`, name: name.slice(0, 1000), size_bytes: size, state: "skipped", reason, updated_at: Date.now() }], { skip: true })]);
}

/** A piece of a ZIP's list of files, as rows. */
async function list(j: Job, at: Look, zip: Zip): Promise<void> {
  const { s } = j.o;
  const read = rangeOf(j, zip.ref);
  const src = rangedSource(zip.size, async (offset, length) => bytesOf(await read(offset, length)));
  const next = () => Object.assign(at, { zip: (at.zip ?? 0) + 1, from: undefined });
  try {
    const dir = await directoryOf(src);
    const { entries, next: more } = await entriesAt(src, dir, at.from ?? dir.from);
    const rows: Record<string, string | number>[] = [];
    for (const e of entries) {
      const file = placed(e);
      if (file) rows.push({ import_id: j.row.id, ...file, zip: at.zip ?? 0, at: e.at, packed: e.packed, size: e.size, method: e.encrypted ? -1 : e.method, crc: e.crc });
      else if (!e.name.endsWith("/")) at.other = (at.other ?? 0) + 1;
    }
    for (let i = 0; i < rows.length; i += ROWS) await s.atomically([s.insertManyStatement("photos_import_file", rows.slice(i, i + ROWS), { skip: true })]);
    if (more === null) {
      if (!(await s.first("photos_import_file", { import_id: j.row.id, zip: at.zip ?? 0 }, { columns: ["name"] }))) await leaveOut(j, zip.ref, zip.name, zip.size, "not_takeout");
      next();
    } else at.from = more;
  } catch (err) {
    if (!(err instanceof DamagedError)) throw err;
    await leaveOut(j, zip.ref, zip.name, zip.size, "damaged");
    next();
  }
}

/** Where in the export a file belongs; null when it is not one of Google Photos'. */
function placed(e: Entry): { dir: string; name: string } | null {
  const parts = e.name.split("/");
  const name = parts.pop()!;
  if (!name || e.name.length > 1000 || parts.length < 3 || parts.some((p) => !p || p === "." || p === "..") || parts[0]!.toLowerCase() !== "takeout" || !PRODUCT_RE.test(parts[1]!)) return null;
  return { dir: parts.slice(2).join("/"), name };
}

const packedOf = ({ zip, at, packed, size, method, crc }: FileRow): Packed => ({ zip, at, packed, size, method, crc });
const sameOf = (f: Pick<FileRow, "crc" | "size">) => `${(f.crc >>> 0).toString(16).padStart(8, "0")}-${f.size}`;
/**
 * The same file in a year's folder and in an album is one: its sum, size and
 * name are the same. Items are taken in this order, so a file with a sidecar
 * comes before the same one without, and what was said about it is not lost.
 */
const refOf = (f: FileRow, sided: boolean) => `${sided ? 0 : 1}-${sameOf(f)}-${f.name}`;

/** Makes items of the next folder. False when there is none. */
async function pair(j: Job, at: Look): Promise<boolean> {
  const { s } = j.o;
  const import_id = j.row.id;
  const [first] = await s.select<{ dir: string }>("photos_import_file", { import_id, dir: { gt: at.dir ?? "" } }, { columns: ["dir"], orderBy: [["dir", "asc"]], limit: 1 });
  if (!first) return false;
  const { dir } = first;
  const files: FileRow[] = [];
  for (let more = true; more && files.length < FOLDER; ) {
    const page = await s.select<FileRow>("photos_import_file", { import_id, dir, name: { gt: files.at(-1)?.name ?? "" } }, { orderBy: [["name", "asc"]], limit: 1000 });
    files.push(...page);
    more = page.length === 1000;
  }
  const title = dir.split("/").pop()!;
  const jsons = files.filter((f) => /\.json$/i.test(f.name));
  const media = files.filter((f) => typeOf("", f.name) || MOTION_RE.test(f.name));
  at.other = (at.other ?? 0) + files.length - jsons.length - media.length;
  const by = new Map(files.map((f) => [f.name, f]));
  const sides = pairSidecars(media.map((f) => f.name), jsons.map((f) => f.name));
  const clips = pairClips(media.map((f) => f.name));
  const spare = new Set<string>();
  const items: Record<string, string | number | null>[] = [];
  const guess = title.match(/(?:^|\D)((?:19|20)\d\d)(?:\D|$)/);
  const locked = isLockedFolder(title);
  for (const f of media) {
    const side = sides.get(f.name);
    const clip = clips.get(f.name);
    const d: TakeoutDetail = { file: packedOf(f), ...(side ? { side: packedOf(by.get(side)!) } : {}), guess: dateInName(f.name) ?? (guess ? Date.UTC(Number(guess[1]), 0, 1, 12) : j.row.created_at), ...(locked ? { locked } : {}), ...(MOTION_RE.test(f.name) ? { mime: "video/mp4" } : {}) };
    if (clip && MOTION_RE.test(clip)) {
      spare.add(clip);
      d.spare = { name: clip, file: packedOf(by.get(clip)!) };
      d.clip = refOf(by.get(clip)!, false);
    } // Two files of one name can be two things: only halves share a sidecar.
    else if (clip && side && sides.get(clip) === side) d.clip = refOf(by.get(clip)!, true);
    items.push({ import_id, ref: refOf(f, side !== undefined), name: `${dir}/${f.name}`.slice(0, 1000), size_bytes: f.size, state: "pending", detail: JSON.stringify(d), updated_at: Date.now() });
  }
  const own = items.filter((_i, n) => !spare.has(media[n]!.name));
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < own.length; i += ROWS) stmts.push(s.insertManyStatement("photos_import_item", own.slice(i, i + ROWS), { skip: true }));
  const album = await albumOf(j, title, jsons.filter((x) => ![...sides.values()].includes(x.name)));
  if (album && !locked) {
    const ref = `takeout:${title.toLowerCase()}`.slice(0, 800);
    stmts.push(s.insertManyStatement("photos_import_set", [{ import_id, ref, kind: "album", ...album }], { skip: true }));
    for (let i = 0; i < own.length; i += ROWS) stmts.push(s.insertManyStatement("photos_import_member", own.slice(i, i + ROWS).map((x) => ({ import_id, set_ref: ref, item_ref: x.ref as string })), { skip: true }));
  }
  if (stmts.length) await s.atomically(stmts);
  at.dir = dir;
  return true;
}

/** What album a folder is, by its own JSON or else by its name; null for a year's folder. */
async function albumOf(j: Job, title: string, jsons: FileRow[]): Promise<{ name: string; description: string } | null> {
  if (!isAlbumFolder(title)) return null;
  // Sidecars of photos that are not there can be left too; the album's own is among the few without a photo's name.
  for (const f of jsons.filter((x) => !/\.[a-z0-9]{2,4}(\..*)?(\(\d+\))?\.json$/i.test(x.name)).slice(0, 5)) {
    const text = await jsonOf(j, zipsOf(j), packedOf(f));
    const album = text === null ? null : readAlbum(text);
    if (album) return album;
  }
  return { name: title, description: "" };
}

const entryOf = (f: Packed): Entry => ({ name: "", method: f.method, crc: f.crc, packed: f.packed, size: f.size, at: f.at, encrypted: f.method < 0 });

/** The text of a JSON file in a ZIP; null when it cannot be read, which is no reason to leave its photo out. */
async function jsonOf(j: Job, zips: Zip[], f: Packed): Promise<string | null> {
  const zip = zips[f.zip]!;
  try {
    return new TextDecoder().decode(await unpackSmall(rangeOf(j, zip.ref), zip.size, entryOf(f), SIDECAR, crc32));
  } catch (err) {
    if (err instanceof DamagedError) return null;
    throw err;
  }
}

async function take(j: Job): Promise<Outcome> {
  const { s, requestId } = j.o;
  const zips = zipsOf(j);
  const underWay = new Map<string, Promise<Did>>();
  /** Files with the same bytes, one after the other and in their order: a sidecar takes a moment to read. */
  const same = new Map<string, Promise<unknown>>();

  const remote = (f: Packed): Remote => {
    const zip = zips[f.zip]!;
    const read = rangeOf(j, zip.ref);
    return {
      // Unpacked from its start each time, it is sent in one go.
      whole: f.method === 8,
      open: async (offset, length) => {
        const small = f.size <= LIMITS.small;
        const body = small ? new Blob([(await unpackSmall(read, zip.size, entryOf(f), f.size, crc32)).slice(offset, length === undefined ? undefined : offset + length)]).stream() : await unpack(read, zip.size, entryOf(f), offset, length);
        return new Response(body, { headers: { "content-length": String(length ?? f.size - offset) } });
      },
    };
  };

  const one = (item: ItemRow): Promise<Did> => {
    let p = underWay.get(item.ref);
    if (!p) {
      const key = item.ref.split("-").slice(1, 3).join("-");
      p = (same.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => opened(item));
      same.set(key, p);
      underWay.set(item.ref, p);
    }
    return p;
  };
  const opened = async (waiting: ItemRow): Promise<Did> => {
    try {
      const item = await withSidecar(waiting);
      if (!item) return "done";
      const { file } = JSON.parse(item.detail!) as TakeoutDetail;
      return await bring(j, item, remote(file), () => clipOf(item));
    } catch (err) {
      if (!(err instanceof DamagedError)) throw err;
      await settle(j, waiting, "skipped", "damaged");
      return "done";
    }
  };

  /** The item with what its sidecar says; null when that settles it. */
  const withSidecar = async (item: ItemRow): Promise<ItemRow | null> => {
    const d = JSON.parse(item.detail ?? "{}") as TakeoutDetail;
    if (!d.side || d.read) return item;
    const said = readSidecar((await jsonOf(j, zips, d.side)) ?? "");
    if (said?.trashed) return settle(j, item, "skipped", "trashed_there").then(() => null);
    const now: TakeoutDetail = { ...d, read: true };
    if (said) {
      const { people, favourite, archived, locked, title, takenAt, place, description } = said;
      Object.assign(now, { takenAt, place, description, favourite, archived, locked: locked || d.locked === true });
      // The name it had before Google cut it.
      const ext = (n: string) => n.match(/\.[^.]+$/)?.[0].toLowerCase();
      if (title && ext(title) === ext(item.name)) now.filename = title;
      if (people.length && !now.locked) {
        const sets = people.map((p) => ({ ref: `person:${p.toLowerCase()}`, name: `People/${p.replace(/\//g, " ")}` }));
        await s.atomically([
          s.insertManyStatement("photos_import_set", sets.map((x) => ({ import_id: j.row.id, ref: x.ref, kind: "tag", name: x.name })), { skip: true }),
          s.insertManyStatement("photos_import_member", sets.map((x) => ({ import_id: j.row.id, set_ref: x.ref, item_ref: item.ref })), { skip: true }),
        ]);
      }
    }
    const detail = JSON.stringify(now);
    await s.update("photos_import_item", { import_id: j.row.id, ref: item.ref, state: "pending" }, { detail });
    return { ...item, detail };
  };

  const itemOf = (ref: string) => s.first<ItemRow>("photos_import_item", { import_id: j.row.id, ref });
  const clipOf = async (still: ItemRow): Promise<AssetRow | null | Did> => {
    const d = JSON.parse(still.detail ?? "{}") as TakeoutDetail;
    if (!d.clip) return null;
    let item = await itemOf(d.clip);
    if (!item && d.spare) {
      const { takenAt, place, guess, locked } = d;
      const video = { file: d.spare.file, mime: "video/mp4", ...(takenAt === undefined ? {} : { takenAt }), ...(place ? { place } : {}), ...(guess === undefined ? {} : { guess }), ...(locked ? { locked } : {}) } satisfies TakeoutDetail;
      await s.atomically([s.insertManyStatement("photos_import_item", [{ import_id: j.row.id, ref: d.clip, name: d.spare.name, size_bytes: d.spare.file.size, state: "pending", detail: JSON.stringify(video), updated_at: Date.now() }], { skip: true })]);
      item = await itemOf(d.clip);
    }
    if (item?.state === "pending") {
      const did = await one(item);
      if (did !== "done") return did;
      item = await itemOf(d.clip);
    }
    const half = item?.asset_id && (item.state === "added" || item.state === "duplicate") ? await clipFor(s, item.asset_id, "image/jpeg", j.row.library_id, j.row.user_id, requestId) : null;
    return half instanceof Response ? null : half;
  };

  return takeSome(j, one, async () => null);
}

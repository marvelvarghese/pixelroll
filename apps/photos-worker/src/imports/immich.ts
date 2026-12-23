import type { ImportProblem } from "@saas/contracts/photos-imports";
import { typeOf } from "@saas/media";
import type { AssetRow } from "../assets.js";
import { AiCustodyError, mintImportKey } from "../ai/custody.js";
import { clipFor } from "../store-asset.js";
import { bring, takeSome, type Detail, type Did } from "./bring.js";
import { ImmichClient, type ImmichAsset } from "./immich-client.js";
import { notNow, settle } from "./items.js";
import { SourceError, type ItemRow, type Job, type Outcome, type Source } from "./job.js";

// Another Immich server's photos (import design §1, §4; PXM-3): what its
// key's owner sees in their timeline and archive, their albums, tags and named
// people, and what they said about each photo. Its locked folder is shown to no
// key, and its trash is left there. The server is only ever read.
//
// Named people come as tags ("People/Ann"): a person here is made of faces that
// a model in this workspace found, and those the server found cannot be compared
// with them.

export interface ImmichSource {
  url: string;
  /** The key's owner there: an import goes on only with a key of the same person. */
  user: string;
  sharedAlbums: boolean;
}

/** Photos a page, and pages a step. */
const PAGE = 250;
const CALLS = 6;
/** Items to a statement: a description may be long, and a statement holds 2 MB. */
const ROWS = 50;

const sourceOf = (j: Job): ImmichSource => JSON.parse(j.row.source) as ImmichSource;

export const immich: Source = async (j) => {
  const { o, row } = j;
  let key: string | null;
  try {
    key = row.credential_ref && (await mintImportKey(o.env.INTEGRATIONS_WORKER, o.ctx.orgId, row.credential_ref, o.requestId));
  } catch (err) {
    if (err instanceof AiCustodyError) return "unknown";
    throw err;
  }
  if (!key) return "key_needed";
  const c = new ImmichClient(sourceOf(j).url, key);
  return { find: () => find(j, c), take: () => take(j, c) };
};

/** A base64 hash as hex. */
function hex(b64: string): string | undefined {
  try {
    const h = [...atob(b64)].map((x) => x.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    return h.length === 40 ? h : undefined;
  } catch {
    return undefined;
  }
}

/** What the server says about a photo, as an item keeps it. */
export function detailOf(a: ImmichAsset, mine: boolean): Detail {
  const x = a.exifInfo ?? {};
  const takenAt = Date.parse(x.dateTimeOriginal ?? a.fileCreatedAt);
  const clock = Date.parse(a.localDateTime);
  const offset = x.timeZone && Number.isFinite(clock - takenAt) ? Math.round((clock - takenAt) / 60_000) : undefined;
  const sha1 = hex(a.checksum);
  return {
    ...(sha1 ? { sha1 } : {}),
    ...(a.originalMimeType ? { mime: a.originalMimeType } : {}),
    ...(Number.isFinite(takenAt) ? { takenAt } : {}),
    ...(offset !== undefined && Math.abs(offset) <= 14 * 60 ? { offset } : {}),
    ...(typeof x.latitude === "number" && typeof x.longitude === "number" && Math.abs(x.latitude) <= 90 && Math.abs(x.longitude) <= 180 ? { place: { lat: x.latitude, lon: x.longitude } } : {}),
    ...(x.description ? { description: x.description.slice(0, 5000) } : {}),
    ...(typeof x.rating === "number" ? { rating: x.rating } : {}),
    // Its owner's favourites and archive are nobody else's.
    ...(mine && a.isFavorite ? { favourite: true } : {}),
    ...(mine && a.visibility === "archive" ? { archived: true } : {}),
    ...(a.livePhotoVideoId ? { clip: a.livePhotoVideoId } : {}),
  };
}

interface Look {
  other?: number;
  /** photos, then the sets, then who is in each. */
  at?: "photos" | "albums" | "tags" | "people" | "members";
  page?: number;
  set?: string;
}

async function find(j: Job, c: ImmichClient): Promise<Outcome> {
  const { s } = j.o;
  const { sharedAlbums, user: me } = sourceOf(j);
  const at = j.cursor as Look;
  const import_id = j.row.id;

  const write = async ({ items: assets, broken }: { items: ImmichAsset[]; broken: (string | null)[] }, setRef?: string): Promise<void> => {
    // One the server says something unreadable about is left out and named; the others come.
    at.other = (at.other ?? 0) + broken.filter((id) => id === null).length;
    const ids = broken.filter((id) => id !== null);
    if (ids.length) await s.atomically([s.insertManyStatement("photos_import_item", ids.map((id) => ({ import_id, ref: id, name: id, size_bytes: 0, state: "skipped", reason: "damaged", updated_at: Date.now() })), { skip: true })]);
    // The moving half of a live photo comes with its still; what is locked or in the trash stays there.
    const seen = assets.filter((a) => !a.isTrashed && (a.visibility === "timeline" || a.visibility === "archive"));
    const rows = seen.map((a) => {
      const mine = a.ownerId === me;
      const reason = !mine && !sharedAlbums ? "not_yours" : a.isOffline ? "source_gone" : typeOf(a.originalMimeType ?? "", a.originalFileName) ? null : "unsupported_type";
      return { import_id, ref: a.id, name: a.originalFileName.slice(0, 1000), size_bytes: a.exifInfo?.fileSizeInByte ?? 0, state: reason ? "skipped" : "pending", reason, detail: reason ? null : JSON.stringify(detailOf(a, mine)), updated_at: Date.now() };
    });
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < rows.length; i += ROWS) stmts.push(s.insertManyStatement("photos_import_item", rows.slice(i, i + ROWS), { skip: true }));
    if (setRef && seen.length) stmts.push(s.insertManyStatement("photos_import_member", seen.map((a) => ({ import_id, set_ref: setRef, item_ref: a.id })), { skip: true }));
    if (stmts.length) await s.atomically(stmts);
  };
  const sets = async (rows: { ref: string; kind: "album" | "tag"; name: string; description?: string }[]): Promise<void> => {
    for (let i = 0; i < rows.length; i += ROWS) await s.atomically([s.insertManyStatement("photos_import_set", rows.slice(i, i + ROWS).map((r) => ({ import_id, ref: r.ref, kind: r.kind, name: r.name.slice(0, 1000), description: (r.description ?? "").slice(0, 5000) })), { skip: true })]);
  };
  /** For what the key need not be allowed. */
  const ifAllowed = async (f: () => Promise<void>): Promise<void> =>
    f().catch((err: unknown) => {
      if (!(err instanceof SourceError && (err.code === "refused" || err.code === "not_found"))) throw err;
    });

  for (let call = 0; call < CALLS; call++) {
    const page = at.page ?? 1;
    switch (at.at ?? "photos") {
      case "photos": {
        const r = await c.search({ withExif: true }, page, PAGE);
        await write(r);
        if (r.next) at.page = r.next;
        else Object.assign(at, { at: "albums", page: 1 });
        break;
      }
      case "albums": {
        const albums = await c.albums(sharedAlbums);
        const owner = (a: (typeof albums)[number]) => a.ownerId ?? a.albumUsers?.find((u) => u.role === "owner")?.user.id;
        await sets(albums.filter((a) => sharedAlbums || owner(a) === me).map((a) => ({ ref: `album:${a.id}`, kind: "album", name: a.albumName, description: a.description ?? "" })));
        Object.assign(at, { at: "tags", page: 1 });
        break;
      }
      case "tags":
        await ifAllowed(async () => sets((await c.tags()).map((t) => ({ ref: `tag:${t.id}`, kind: "tag", name: t.value }))));
        Object.assign(at, { at: "people", page: 1 });
        break;
      case "people": {
        let more = false;
        await ifAllowed(async () => {
          const r = await c.people(page);
          await sets(r.people.map((p) => ({ ref: `person:${p.id}`, kind: "tag", name: `People/${p.name.replace(/\//g, " ")}` })));
          more = r.more;
        });
        Object.assign(at, more ? { page: page + 1 } : { at: "members", page: 1 });
        break;
      }
      case "members": {
        const [set] = await s.select<{ ref: string }>("photos_import_set", { import_id, ref: at.page && at.page > 1 ? at.set! : { gt: at.set ?? "" } }, { columns: ["ref"], orderBy: [["ref", "asc"]], limit: 1 });
        if (!set) return { next: "done" };
        const [kind, id] = set.ref.split(":") as ["album" | "tag" | "person", string];
        // Deleted over there a moment ago: then nothing is in it.
        const r = await c.search({ ...(kind === "album" ? { albumIds: [id] } : kind === "tag" ? { tagIds: [id] } : { personIds: [id] }), withExif: true }, page, PAGE).catch((err: unknown) => {
          if (err instanceof SourceError && err.code === "not_found") return { items: [], broken: [], next: null };
          throw err;
        });
        await write(r, set.ref);
        Object.assign(at, { set: set.ref, page: r.next ?? 1 });
        break;
      }
    }
  }
  return { next: "more" };
}

const remote = (c: ImmichClient, id: string) => ({ open: (offset: number, length?: number) => c.original(id, offset, length) });

async function take(j: Job, c: ImmichClient): Promise<Outcome> {
  const { s, requestId } = j.o;
  const underWay = new Map<string, Promise<Did>>();
  /** A live photo's video may be asked for by its still while it is an item of its own. */
  const one = (item: ItemRow): Promise<Did> => {
    let p = underWay.get(item.ref);
    if (!p) underWay.set(item.ref, (p = bring(j, item, remote(c, item.ref), () => clipOf(item))));
    return p;
  };
  const itemOf = (ref: string) => s.first<ItemRow>("photos_import_item", { import_id: j.row.id, ref });
  const clipOf = async (still: ItemRow): Promise<AssetRow | null | Did> => {
    const { clip } = JSON.parse(still.detail ?? "{}") as Detail;
    if (!clip) return null;
    let item = await itemOf(clip);
    if (!item) {
      const a = await c.asset(clip).catch((err: unknown) => {
        if (err instanceof SourceError && (err.code === "not_found" || err.code === "refused")) return null;
        throw err;
      });
      if (!a) return null;
      await s.atomically([s.insertManyStatement("photos_import_item", [{ import_id: j.row.id, ref: clip, name: a.originalFileName.slice(0, 1000), size_bytes: a.exifInfo?.fileSizeInByte ?? 0, state: "pending", detail: JSON.stringify(detailOf(a, false)), updated_at: Date.now() }], { skip: true })]);
      item = (await itemOf(clip))!;
    }
    if (item.state === "pending") {
      const did = await one(item).catch(async (err: unknown): Promise<Did> => {
        if (!(err instanceof SourceError && (err.code === "not_found" || err.code === "refused"))) throw err;
        await settle(j, item!, "skipped", "source_gone");
        return "done";
      });
      if (typeof did === "string" && did !== "done") return did;
      // One that cannot be had after a few tries does not keep its photo out.
      if (typeof did === "object" && (await answers(c)) === null) await notNow(j, item, did.later);
      item = (await itemOf(clip))!;
      if (item.state === "pending") return did === "done" ? "more" : did;
    }
    const half = item.asset_id && (item.state === "added" || item.state === "duplicate") ? await clipFor(s, item.asset_id, "image/jpeg", j.row.library_id, j.row.user_id, requestId) : null;
    // Not one that can be joined: the photo is worth having without it.
    return half instanceof Response ? null : half;
  };
  return takeSome(j, one, () => answers(c));
}

/** Is it the server, or the key, that is the trouble? */
async function answers(c: ImmichClient): Promise<ImportProblem | null> {
  try {
    await c.me();
    return null;
  } catch (err) {
    if (!(err instanceof SourceError)) throw err;
    return err.code === "refused" ? "source_refused" : "source_unavailable";
  }
}

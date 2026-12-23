import type { PhotoChange, PhotoChanges } from "@saas/contracts/photos";
import { Albums, controlScope, readableAssets, type AlbumRow, type SharedLinkRow } from "@saas/photos-db";
import { activityWire, type ActivityRow } from "./activities.js";
import { albumWire } from "./albums.js";
import { assetViews, type AssetRow } from "./assets.js";
import { readChange } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { inRequest, bodyOf, iso, open, type Opened } from "./open.js";
import { linkWire } from "./shared-links.js";
import { tagWire, type TagRow } from "./tags.js";

// The change feed a person's devices follow (photos-api design §2; PXA-13).
//
//   GET  …/photos/changes        ?since=<cursor|now>&device=<id>&limit=
//   GET  …/photos/changes        …&detail=true: for the Immich gateway, which keeps no
//        copy to compare with: an album's people and who left it, what is new to
//        this person as a whole (`joined`), and why a photo is no longer seen
//   POST …/photos/changes:ack    {device, cursor}
//
// A device says how far it has read (`since`), or lets us remember
// (`device`, and an ack once it has kept what it read). A page is a piece of
// the tenant's one ordered log, with each thing in it as this person sees it
// now, and nothing they do not. So a page read twice, or late, does no harm,
// and what a person may no longer see comes as a delete.
//
// What is new to a person as a whole (a library, an album, a partner) comes as
// one change; what it holds is read from its own route, once.

export const FEED_RE = /^\/v1\/organizations\/([^/]+)\/photos\/changes$/;
export const FEED_ACK_RE = /^\/v1\/organizations\/([^/]+)\/photos\/changes:ack$/;
const DEVICE_RE = /^[\w.:-]{1,128}$/;
/** Beside the Immich gateway's own streams in `photos_device_cursor`. */
const STREAM = "native";

interface Logged {
  seq: number;
  library_id: string | null;
  entity: string;
  entity_id: string;
  at: number;
}

interface Partner {
  sharer_id: string;
  shared_with_id: string;
  in_timeline: number;
}

interface Entry {
  kind: string;
  id: string;
  libraryId: string | null;
  at: number;
}

const newest = async (o: Opened): Promise<number> => (await o.s.select<{ seq: number }>("photos_change", {}, { columns: ["seq"], orderBy: [["seq", "desc"]], limit: 1 }))[0]?.seq ?? 0;
const cursorKey = (o: Opened, device: string) => ({ user_id: o.ctx.actorId, device_id: device, stream_type: STREAM });
const two = (id: string): [string, string] => {
  const cut = id.indexOf("/");
  return [id.slice(0, cut), id.slice(cut + 1)];
};

/** Each thing once, where it changed last: its state is read now, so the earlier ones would say the same. */
function latest(rows: Logged[]): Entry[] {
  const out = new Map<string, Entry>();
  for (const r of rows) {
    const { kind, id } = readChange(r.entity, r.entity_id);
    out.delete(`${kind} ${id}`);
    out.set(`${kind} ${id}`, { kind, id, libraryId: r.library_id, at: r.at });
  }
  return [...out.values()];
}

/**
 * For a request about some libraries: without the photos that are in others.
 * One that is deleted is in none now, but its change says which it was in.
 */
async function inScope(o: Opened, entries: Entry[]): Promise<Entry[]> {
  const scope = o.viewer.scope!;
  const ids = entries.flatMap((e) => (e.kind === "asset" ? [e.id] : e.kind === "album_asset" ? [two(e.id)[1]] : []));
  const elsewhere = new Set((ids.length ? await o.s.select<{ id: string; library_id: string }>("photos_asset", { id: { in: [...new Set(ids)] } }, { columns: ["id", "library_id"] }) : []).filter((r) => !scope.includes(r.library_id)).map((r) => r.id));
  return entries.filter((e) => {
    if (e.kind === "asset") return !elsewhere.has(e.id) && (e.libraryId === null || scope.includes(e.libraryId));
    if (e.kind === "album_asset") return !elsewhere.has(two(e.id)[1]);
    if (e.kind !== "access") return true;
    const [what, id] = two(two(e.id)[1]);
    return what !== "library" || scope.includes(id);
  });
}

/** Everything on a page that this person may know of, as they see it now. */
async function seen(o: Opened, all: Entry[], detail: { since: number } | null): Promise<PhotoChange[]> {
  const { s, viewer } = o;
  const entries = viewer.scope ? await inScope(o, all) : all;
  const me = viewer.userId;
  const has = (...kinds: string[]) => entries.some((e) => kinds.includes(e.kind));
  /** The ids after the first slash, of one kind: what is in an album, or what is this person's. */
  const under = (kind: string, first?: string) => ({ in: entries.filter((e) => e.kind === kind && (first === undefined || two(e.id)[0] === first)).map((e) => two(e.id)[1]) });

  const assetIds = entries.filter((e) => e.kind === "asset").map((e) => e.id);
  const rows = await readableAssets<AssetRow>(o.env, o.ctx, viewer, [...new Set([...assetIds, ...under("album_asset").in])]);
  const views = new Map((await assetViews(s, rows, viewer)).map((v) => [v.id, v]));
  const unseen = { in: assetIds.filter((id) => !views.has(id)) };
  const some = unseen.in.length > 0;

  const none = Promise.resolve([] as never[]);
  const links = controlScope(o.env, o.ctx);
  const [albums, partners, owners, placed, remarks, tags, stacks, members, memories, shared] = await Promise.all([
    has("asset", "album", "album_asset", "activity", "access") ? new Albums(o.env, o.ctx).list(me) : (none as Promise<AlbumRow[]>),
    some || has("partner") ? Promise.all([s.select<Partner>("photos_partner", { shared_with_id: me }), s.select<Partner>("photos_partner", { sharer_id: me })]).then((p) => p.flat()) : (none as Promise<Partner[]>),
    some ? s.select<{ id: string; owner_id: string }>("photos_asset", { id: unseen }, { columns: ["id", "owner_id"] }) : none,
    has("asset", "album_asset") ? s.select<{ album_id: string; asset_id: string }>("photos_album_asset", { asset_id: { in: [...assetIds, ...under("album_asset").in] } }, { columns: ["album_id", "asset_id"] }) : none,
    has("activity") ? s.select<ActivityRow>("photos_activity", { id: under("activity") }) : none,
    has("tag") ? s.select<TagRow>("photos_tag", { owner_id: me, id: under("tag", me) }) : none,
    has("stack") ? s.select<{ id: string; primary_asset_id: string }>("photos_stack", { owner_id: me, id: under("stack", me) }) : none,
    has("stack") ? s.select<{ stack_id: string; asset_id: string }>("photos_stack_asset", { stack_id: under("stack", me) }) : none,
    has("memory") ? s.select<{ day: string; saved: number; hidden: number; seen_at: number | null }>("photos_memory", { owner_id: me, day: under("memory", me) }) : none,
    has("shared_link") ? links.select<SharedLinkRow>("photos_shared_link", { owner_id: me, id: under("shared_link", me) }) : none,
  ]);
  // A stack may reach over libraries, and an album's remarks may be about any photo in it.
  const about = await inRequest(o, [...members.map((m) => m.asset_id), ...remarks.flatMap((r) => r.asset_id ?? [])]);
  const stacked = members.filter((m) => about.has(m.asset_id));
  const activities = remarks.filter((r) => r.asset_id === null || about.has(r.asset_id));
  const albumOf = new Map(albums.map((a) => [a.id, a]));
  // What an album shows of its photos: none in the trash, none locked, not even to their owner.
  const shows = new Set(rows.filter((r) => r.trashed_at === null && r.visibility !== "locked").map((r) => r.id));
  const inAlbum = new Set(placed.filter((x) => albumOf.has(x.album_id) && shows.has(x.asset_id)).map((x) => `${x.album_id}/${x.asset_id}`));

  // Let into an album since this page began: all of it is new to them.
  const mine = detail && albums.length ? await s.select<{ album_id: string; added_at: number }>("photos_album_member", { user_id: me, added_at: { gte: detail.since } }, { columns: ["album_id", "added_at"] }) : [];
  const joined = new Set(mine.map((m) => m.album_id));
  const exists = new Set(owners.map((r) => r.id));
  const album = async (a: AlbumRow) => ({ album: await albumWire(o, a, detail !== null), ...(joined.has(a.id) ? { joined: true } : {}) });

  // Who may have had a photo that they do not see now: people of its library,
  // of an album it is in, and partners of its owner. Nobody else is told that
  // there was one.
  const sharers = partners.filter((p) => p.shared_with_id === me).map((p) => p.sharer_id);
  const near = new Set(viewer.libraries.keys());
  if (some && sharers.length) for (const l of await links.select<{ library_id: string }>("photos_library_member", { user_id: { in: sharers }, role: { not: "viewer" } }, { columns: ["library_id"] })) near.add(l.library_id);
  const lost = new Set([...placed.filter((x) => albumOf.has(x.album_id)).map((x) => x.asset_id), ...owners.filter((r) => sharers.includes(r.owner_id)).map((r) => r.id)]);

  const out: PhotoChange[] = [];
  for (const e of entries) {
    const at = iso(e.at);
    const [first, second] = two(e.id);
    const either = <U extends object>(now: U | null | undefined) => (now ? ({ at, op: "upsert", ...now } as const) : ({ at, op: "delete" } as const));
    switch (e.kind) {
      case "asset": {
        const asset = views.get(e.id);
        if (asset || lost.has(e.id) || (e.libraryId && near.has(e.libraryId))) out.push({ kind: "asset", id: e.id, ...either(asset && { asset }), ...(detail && !asset ? { libraryId: e.libraryId, gone: !exists.has(e.id) } : {}) });
        break;
      }
      case "album": {
        const now = albumOf.get(e.id);
        if (now) out.push({ kind: "album", id: e.id, ...either(await album(now)) });
        break;
      }
      case "album_asset": {
        const asset = inAlbum.has(e.id) ? views.get(second) : undefined;
        if (albumOf.has(first)) out.push({ kind: "album_asset", albumId: first, assetId: second, ...either(asset && { asset }) });
        break;
      }
      case "activity": {
        const row = activities.find((x) => x.id === second && x.album_id === first);
        if (albumOf.has(first)) out.push({ kind: "activity", albumId: first, id: second, ...either(row && { activity: activityWire(row) }) });
        break;
      }
      case "partner": {
        const row = partners.find((p) => p.sharer_id === first && p.shared_with_id === second);
        // Whether my photos are in their timeline is their business.
        if (first === me || second === me) out.push({ kind: "partner", sharerId: first, sharedWithId: second, ...either(row && (first === me ? {} : { inTimeline: row.in_timeline === 1 })) });
        break;
      }
      case "access": {
        const [what, id] = two(second);
        if (first !== me) {
          if (detail && what === "album" && albumOf.has(id)) out.push({ kind: "album_member", albumId: id, userId: first, op: "delete", at });
          break;
        }
        // An album they are let into has its own change in this page or a later one.
        if (what === "library") out.push({ kind: "library", id, ...either(viewer.libraries.has(id) ? { role: viewer.libraries.get(id)! } : null) });
        else if (!albumOf.has(id)) out.push({ kind: "album", id, op: "delete", at });
        break;
      }
      default: {
        if (first !== me) break;
        if (e.kind === "tag") {
          const tag = tags.find((t) => t.id === second);
          out.push({ kind: "tag", id: second, ...either(tag && { tag: tagWire(tag) }) });
        } else if (e.kind === "stack") {
          const k = stacks.find((x) => x.id === second);
          const assetIds = k ? stacked.filter((m) => m.stack_id === k.id).map((m) => m.asset_id) : [];
          // As in `stacks.ts`: one photo of it, in a request about some libraries, is no stack.
          const whole = k && (!viewer.scope || assetIds.length > 1);
          out.push({ kind: "stack", id: second, ...either(whole ? { primaryAssetId: assetIds.includes(k.primary_asset_id) || !viewer.scope ? k.primary_asset_id : assetIds[0]!, assetIds } : undefined) });
        } else if (e.kind === "memory") {
          const m = memories.find((x) => x.day === second);
          if (m) out.push({ kind: "memory", day: second, op: "upsert", at, saved: m.saved === 1, hidden: m.hidden === 1, seen: m.seen_at !== null });
        } else if (e.kind === "shared_link") {
          const link = shared.find((l) => l.id === second);
          out.push({ kind: "shared_link", id: second, ...either(link && { link: linkWire(link, null, Date.now()) }) });
        }
      }
    }
  }
  // An album shows other photos, with another count, cover and dates, when one
  // of its own is trashed, locked, brought back or given another date.
  const said = new Set(out.flatMap((c) => (c.kind === "album" ? [c.id] : [])));
  const moved = new Set(assetIds);
  const at = iso(entries.at(-1)?.at ?? 0);
  const around = placed.filter((x) => moved.has(x.asset_id) && albumOf.has(x.album_id));
  for (const x of around) {
    const asset = inAlbum.has(`${x.album_id}/${x.asset_id}`) ? views.get(x.asset_id) : undefined;
    out.push({ kind: "album_asset", albumId: x.album_id, assetId: x.asset_id, at, ...(asset ? { op: "upsert", asset } : { op: "delete" }) });
  }
  for (const id of new Set(around.map((x) => x.album_id))) {
    const now = albumOf.get(id);
    if (now && !said.has(id)) out.push({ kind: "album", id, op: "upsert", at, ...(await album(now)) });
  }
  return out;
}

export async function handleFeed(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const q = new URL(request.url).searchParams;
  const [since, device, limit] = [q.get("since"), q.get("device"), Number(q.get("limit") ?? 500)];
  if (device !== null && !DEVICE_RE.test(device)) return errorResponse("validation_failed", "device: up to 128 letters, digits, dots, colons, dashes", 400, requestId);
  if ((since === null && device === null) || (since !== null && since !== "now" && !/^\d{1,15}$/.test(since)) || !Number.isInteger(limit) || limit < 1 || limit > 1000) return errorResponse("validation_failed", "since: a cursor, or now; or device: one that has acknowledged; limit: 1 to 1000", 400, requestId);
  const top = await newest(o);
  const from = since === "now" ? top : since !== null ? Number(since) : ((await o.s.first<{ cursor: number }>("photos_device_cursor", cursorKey(o, device!)))?.cursor ?? null);
  // A device we do not know, or one that is ahead of us: it reads everything once, then follows from here.
  if (from === null || from > top) return successResponse({ changes: [], cursor: String(top), more: false, reset: true } satisfies PhotoChanges, requestId);
  const rows = from === top ? [] : await o.s.select<Logged>("photos_change", { seq: { gt: from } }, { columns: ["seq", "library_id", "entity", "entity_id", "at"], orderBy: [["seq", "asc"]], limit });
  const data: PhotoChanges = { changes: await seen(o, latest(rows), q.get("detail") === "true" ? { since: rows[0]?.at ?? 0 } : null), cursor: String(rows.at(-1)?.seq ?? from), more: rows.length === limit, reset: false };
  return successResponse(data, requestId);
}

/** A device has kept what it read up to here. An older ack that arrives late does not take it back. */
export async function handleFeedAck(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const { device, cursor } = await bodyOf(request);
  if (typeof device !== "string" || !DEVICE_RE.test(device) || typeof cursor !== "string" || !/^\d{1,15}$/.test(cursor) || Number(cursor) > (await newest(o))) return errorResponse("validation_failed", "device; cursor: one the feed gave", 400, requestId);
  const was = await o.s.first<{ cursor: number }>("photos_device_cursor", cursorKey(o, device));
  const now = Math.max(was?.cursor ?? 0, Number(cursor));
  await o.s.atomically([o.s.upsertStatement("photos_device_cursor", ["tenant_id", "user_id", "device_id", "stream_type"], { ...cursorKey(o, device), cursor: now, acked_at: Date.now() })]);
  return successResponse({ device, cursor: String(now) }, requestId);
}

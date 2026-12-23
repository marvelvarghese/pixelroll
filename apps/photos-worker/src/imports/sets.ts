import { Albums, editableAssets, newId } from "@saas/photos-db";
import { adding } from "../albums.js";
import type { AssetRow } from "../assets.js";
import { change } from "../changes.js";
import { askKeeper, recheckInAlbum } from "../placement.js";
import { ensureTags, tagging, tagName } from "../tags.js";
import type { Job, Outcome } from "./job.js";

// Albums and tags an import found, filled once their photos are here (PXM-3).
// Which photo belongs where was written down while looking, so this may be cut
// off or run again: a photo is in an album once. An album made by an import is
// remembered for its person, and a later import of the same one fills that.

const PAGE = 400;
const SETS = 10;

interface SetRow {
  ref: string;
  kind: "album" | "tag";
  name: string;
  description: string;
  next: string;
}

export async function fillSets(j: Job): Promise<Outcome> {
  const { s } = j.o;
  const sets = await s.select<SetRow>("photos_import_set", { import_id: j.row.id, next: { not: null } }, { orderBy: [["ref", "asc"]], limit: SETS });
  for (const set of sets) {
    const members = await s.select<{ item_ref: string }>("photos_import_member", { import_id: j.row.id, set_ref: set.ref, item_ref: { gt: set.next } }, { columns: ["item_ref"], orderBy: [["item_ref", "asc"]], limit: PAGE });
    const items = members.length ? await s.select<{ asset_id: string }>("photos_import_item", { import_id: j.row.id, ref: { in: members.map((m) => m.item_ref) }, state: { in: ["added", "duplicate"] }, asset_id: { not: null } }, { columns: ["asset_id"] }) : [];
    const assetIds = [...new Set(items.map((i) => i.asset_id))];
    await (set.kind === "album" ? intoAlbum(j, set, assetIds) : tagged(j, set, assetIds));
    await s.update("photos_import_set", { import_id: j.row.id, ref: set.ref }, { next: members.length === PAGE ? members.at(-1)!.item_ref : null });
  }
  return { next: sets.length === SETS || (await s.count("photos_import_set", { import_id: j.row.id, next: { not: null } })) > 0 ? "more" : "done" };
}

/** The album here that a source's album is, made if there is none, or if its owner deleted it. */
async function albumFor(j: Job, set: SetRow): Promise<string> {
  const { s, env, ctx } = j.o;
  const user_id = j.row.user_id;
  const made = await s.first<{ album_id: string }>("photos_import_album", { user_id, ref: set.ref });
  if (made && (await new Albums(env, ctx).get(made.album_id, user_id))?.role === "owner") return made.album_id;
  const now = Date.now();
  const id = newId("alb", now);
  await s.atomically([
    s.insertStatement("photos_album", { id, owner_id: user_id, name: [...set.name.trim()].slice(0, 500).join("") || "Untitled", description: [...set.description.trim()].slice(0, 5000).join(""), created_at: now, updated_at: now }),
    s.upsertStatement("photos_import_album", ["tenant_id", "user_id", "ref"], { user_id, ref: set.ref, album_id: id }),
    change(s, "album", id, "upsert", now),
  ]);
  return id;
}

async function intoAlbum(j: Job, set: SetRow, assetIds: string[]): Promise<void> {
  const { o } = j;
  const { s, env, ctx } = o;
  const albumId = await albumFor(j, set);
  if (assetIds.length === 0) return;
  const now = Date.now();
  const add = await adding(o, albumId, assetIds, now);
  if (add.added.length === 0) return;
  const again = await recheckInAlbum(env, ctx, s, albumId, add.added, now);
  await s.atomically([...add.statements, ...again, s.updateStatement("photos_album", { id: albumId }, { updated_at: now }), change(s, "album", albumId, "upsert", now)]);
  if (again.length) await askKeeper(env, ctx, o.requestId);
}

async function tagged(j: Job, set: SetRow, assetIds: string[]): Promise<void> {
  const { s, env, ctx, viewer } = j.o;
  const name = tagName(set.name);
  if (!name || assetIds.length === 0) return;
  const now = Date.now();
  const [tag] = await ensureTags(s, j.row.user_id, [name], now);
  if (!tag) return;
  await s.atomically(tagging(s, [tag.id], await editableAssets<AssetRow>(env, ctx, viewer, assetIds), now));
}

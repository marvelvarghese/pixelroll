import type { PhotoTag } from "@saas/contracts/photos";
import { editableAssets, newId, type IndexScope } from "@saas/photos-db";
import type { AssetRow } from "./assets.js";
import { change, changes } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { assetIdsOf, bodyOf, iso, open } from "./open.js";

// Tags (PXA-9). A tag is one person's, and its name is its whole path
// ("Places/Nepal"): asking for "Places" finds what is under it too.
//
//   GET|POST      …/photos/tags                       {name, color?}
//   PATCH|DELETE  …/photos/tags/{tag}                 {name?, color?}
//   POST          …/photos/tags:assign | :unassign    {tagIds, assetIds}

export const TAGS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tags$/;
export const TAG_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tags\/(tag_[0-9A-HJKMNP-TV-Z]{26})$/;
export const TAGS_ASSIGN_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tags:(assign|unassign)$/;
const TAG_ID_RE = /^tag_[0-9A-HJKMNP-TV-Z]{26}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const MAX_TAGS = 1000;

export interface TagRow {
  id: string;
  name: string;
  color: string | null;
  created_at: number;
}

export const tagWire = (r: TagRow): PhotoTag => ({ id: r.id, name: r.name, color: r.color, createdAt: iso(r.created_at) });

/** "  Places / Nepal " → "Places/Nepal"; null for no name at all, or too long a one. */
export function tagName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const name = v.split("/").map((p) => p.trim()).filter(Boolean).join("/");
  return name && [...name].length <= 500 ? name : null;
}

export async function handleTags(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  if (request.method === "GET") {
    const rows = await o.s.select<TagRow>("photos_tag", { owner_id: actorId }, { orderBy: [["name", "asc"]], limit: MAX_TAGS });
    return successResponse(rows.map(tagWire), requestId);
  }
  const b = await bodyOf(request);
  const name = tagName(b.name);
  const color = b.color ?? null;
  if (!name || !(color === null || (typeof color === "string" && COLOR_RE.test(color)))) return errorResponse("validation_failed", "name: up to 500 characters, with / between levels; color: #rrggbb", 400, requestId);
  const [tag] = await ensureTags(o.s, actorId, [name], Date.now());
  if (!tag) return errorResponse("quota_exceeded", `A person has up to ${MAX_TAGS} tags`, 409, requestId);
  if (color !== null && color !== tag.color) await o.s.update("photos_tag", { id: tag.id }, { color: (color as string).toLowerCase(), updated_at: Date.now() });
  return successResponse(tagWire((await o.s.first<TagRow>("photos_tag", { id: tag.id }))!), requestId, 201);
}

/** A person's tags by name, made where they are missing. */
export async function ensureTags(s: IndexScope, ownerId: string, names: string[], now: number): Promise<TagRow[]> {
  if (names.length === 0) return [];
  const have = await s.select<TagRow>("photos_tag", { owner_id: ownerId }, { limit: MAX_TAGS });
  const byName = new Map(have.map((t) => [t.name.toLowerCase(), t]));
  const missing = [...new Map(names.map((n) => [n.toLowerCase(), n])).values()].filter((n) => !byName.has(n.toLowerCase())).slice(0, MAX_TAGS - have.length);
  if (missing.length) {
    const rows = missing.map((name) => ({ id: newId("tag", now), owner_id: ownerId, name, created_at: now, updated_at: now }));
    // Two photos with one new word may arrive at once: the first makes the tag.
    await s.atomically([s.insertManyStatement("photos_tag", rows, { skip: true }), changes(s, "tag", rows.map((r) => `${ownerId}/${r.id}`), "upsert", now)]);
    for (const t of await s.select<TagRow>("photos_tag", { owner_id: ownerId }, { limit: MAX_TAGS })) byName.set(t.name.toLowerCase(), t);
  }
  return [...new Set(names.map((n) => byName.get(n.toLowerCase())).filter((t) => t !== undefined))];
}

/** Statements that tag photos, and say so. */
export function tagging(s: IndexScope, tagIds: string[], assets: { id: string; library_id: string }[], now: number): D1PreparedStatement[] {
  if (tagIds.length === 0 || assets.length === 0) return [];
  return [
    s.insertManyStatement("photos_asset_tag", tagIds.flatMap((tag_id) => assets.map((a) => ({ tag_id, asset_id: a.id, added_at: now }))), { skip: true }),
    ...assetChanges(s, assets, now),
  ];
}

/** One change for each photo, in its library's feed. */
export function assetChanges(s: IndexScope, assets: { id: string; library_id: string }[], now: number, op: "upsert" | "delete" = "upsert"): D1PreparedStatement[] {
  return [...new Set(assets.map((a) => a.library_id))].map((lib) => changes(s, "asset", assets.filter((a) => a.library_id === lib).map((a) => a.id), op, now, lib));
}

export async function handleTag(request: Request, env: Env, org: string, tagId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const tag = await o.s.first<TagRow>("photos_tag", { id: tagId, owner_id: actorId });
  if (!tag) return errorResponse("not_found", "No such tag", 404, requestId);
  const now = Date.now();
  // The tags under it go, or are renamed, with it.
  const under = (await o.s.select<TagRow>("photos_tag", { owner_id: actorId }, { limit: MAX_TAGS })).filter((t) => t.name.toLowerCase().startsWith(`${tag.name.toLowerCase()}/`));
  if (request.method === "DELETE") {
    const ids = { in: [tag.id, ...under.map((t) => t.id)] };
    await o.s.atomically([o.s.deleteStatement("photos_asset_tag", { tag_id: ids }), o.s.deleteStatement("photos_tag", { id: ids, owner_id: actorId }), changes(o.s, "tag", ids.in.map((t) => `${actorId}/${t}`), "delete", now)]);
    return successResponse({ id: tagId, deleted: ids.in }, requestId);
  }
  const b = await bodyOf(request);
  const name = b.name === undefined ? tag.name : tagName(b.name);
  const color = b.color === undefined ? tag.color : b.color;
  if (!name || !(color === null || (typeof color === "string" && COLOR_RE.test(color)))) return errorResponse("validation_failed", "name: up to 500 characters, with / between levels; color: #rrggbb or null", 400, requestId);
  if (name.toLowerCase().startsWith(`${tag.name.toLowerCase()}/`)) return errorResponse("validation_failed", "A tag cannot go under itself", 400, requestId);
  try {
    await o.s.atomically([
      o.s.updateStatement("photos_tag", { id: tagId }, { name, color: color?.toLowerCase() ?? null, updated_at: now }),
      change(o.s, "tag", `${actorId}/${tagId}`, "upsert", now),
      ...(name === tag.name ? [] : under.flatMap((t) => [o.s.updateStatement("photos_tag", { id: t.id }, { name: name + t.name.slice(tag.name.length), updated_at: now }), change(o.s, "tag", `${actorId}/${t.id}`, "upsert", now)])),
    ]);
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) return errorResponse("conflict", "You already have a tag with that name", 409, requestId);
    throw err;
  }
  return successResponse(tagWire((await o.s.first<TagRow>("photos_tag", { id: tagId }))!), requestId);
}

export async function handleTagsAssign(request: Request, env: Env, org: string, action: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const assetIds = assetIdsOf(b.assetIds);
  const tagIds = Array.isArray(b.tagIds) && b.tagIds.length <= 20 && b.tagIds.every((t) => typeof t === "string" && TAG_ID_RE.test(t)) ? [...new Set(b.tagIds as string[])] : null;
  if (!assetIds?.length || !tagIds?.length) return errorResponse("validation_failed", "tagIds: 1 to 20; assetIds: 1 to 500", 400, requestId);
  if ((await o.s.count("photos_tag", { id: { in: tagIds }, owner_id: actorId })) !== tagIds.length) return errorResponse("not_found", "No such tag", 404, requestId);
  const mine = await editableAssets<AssetRow>(env, o.ctx, o.viewer, assetIds);
  const now = Date.now();
  if (mine.length) {
    await o.s.atomically(action === "assign" ? tagging(o.s, tagIds, mine, now) : [o.s.deleteStatement("photos_asset_tag", { tag_id: { in: tagIds }, asset_id: { in: mine.map((a) => a.id) } }), ...assetChanges(o.s, mine, now)]);
  }
  const done = new Set(mine.map((a) => a.id));
  return successResponse({ changed: [...done], refused: assetIds.filter((id) => !done.has(id)) }, requestId);
}

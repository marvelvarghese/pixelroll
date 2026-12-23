import type { PhotoTag } from "@saas/contracts/photos";
import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { assetIdsOf, chunks, each, tagWire, viewAssets, type FeedAsset } from "./assets.js";
import type { AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, ImmichError } from "./http.js";
import { nativeJson, sending } from "./native.js";
import { on, type ServerRequest } from "./surface.js";

const COLOR_RE = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;

// Tags (PXK-6). A native tag's name is its whole path; Immich has a tag for
// each level, so the levels above one are made with it.

const list = (r: ServerRequest, u: AppUser) => nativeJson<PhotoTag[]>(r, u, "/photos/tags");
const add = (r: ServerRequest, u: AppUser, name: string, color?: string | null) => nativeJson<PhotoTag>(r, u, "/photos/tags", sending("POST", { name, ...(color ? { color } : {}) }));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function tagIn(r: ServerRequest, u: AppUser, need: string): Promise<{ tag: PhotoTag; all: PhotoTag[] }> {
  const all = await list(r, u);
  const tag = all.find((t) => t.id === fromImmichId(r.params.id!, "tag"));
  if (!tag) throw new ImmichError(400, `Not found or no ${need} access`);
  return { tag, all };
}

function nameOf(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new ImmichError(400, "name is required");
  if (v.includes("/")) throw new ImmichError(400, 'Tag name cannot contain slash characters ("/")');
  return v.trim();
}
/** "#a1b2c3", with or without its #; null for none. */
function colorOf(v: unknown): string | null | undefined {
  if (v === undefined || v === null || v === "") return v === undefined ? undefined : null;
  const m = typeof v === "string" ? COLOR_RE.exec(v) : null;
  if (!m) throw new ImmichError(400, "color: a hex color");
  return `#${m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]}`.toLowerCase();
}

/** Makes a tag and the ones above it, those that are missing; all by name. */
async function withLevels(r: ServerRequest, u: AppUser, names: string[], all: PhotoTag[]): Promise<PhotoTag[]> {
  const out: PhotoTag[] = [];
  for (const name of names) {
    const parts = name.split("/").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) throw new ImmichError(400, "tags: names");
    let last: PhotoTag | undefined;
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      last = all.find((t) => same(t.name, path));
      if (!last) all.push((last = await add(r, u, path)));
    }
    out.push(last!);
  }
  return out;
}

on("GET", "/tags", signedIn(async (r, u) => {
  const all = await list(r, u);
  return all.map((t) => tagWire(t, all));
}));

on("POST", "/tags", signedIn(async (r, u) => {
  const b = await bodyOf(r.request);
  const [name, color, all] = [nameOf(b.name), colorOf(b.color), await list(r, u)];
  const parent = b.parentId ? all.find((t) => t.id === fromImmichId(String(b.parentId), "tag")) : undefined;
  if (b.parentId && !parent) throw new ImmichError(400, "Not found or no tag.read access");
  const value = parent ? `${parent.name}/${name}` : name;
  if (all.some((t) => same(t.name, value))) throw new ImmichError(400, "A tag with that name already exists");
  return tagWire(await add(r, u, value, color), all);
}));

on("PUT", "/tags", signedIn(async (r, u) => {
  const { tags } = await bodyOf(r.request);
  if (!Array.isArray(tags) || tags.length > 100 || !tags.every((t) => typeof t === "string")) throw new ImmichError(400, "tags: up to 100 names");
  const all = await list(r, u);
  const made = await withLevels(r, u, tags as string[], all);
  return made.map((t) => tagWire(t, all));
}));

on("GET", "/tags/{id}", signedIn(async (r, u) => {
  const { tag, all } = await tagIn(r, u, "tag.read");
  return tagWire(tag, all);
}));

on("PATCH", "/tags/{id}", signedIn(async (r, u) => {
  const { tag, all } = await tagIn(r, u, "tag.update");
  const b = await bodyOf(r.request);
  const color = colorOf(b.color);
  const patch = { ...(b.name === undefined ? {} : { name: [...tag.name.split("/").slice(0, -1), nameOf(b.name)].join("/") }), ...(color === undefined ? {} : { color }) };
  return tagWire(Object.keys(patch).length ? await nativeJson<PhotoTag>(r, u, `/photos/tags/${tag.id}`, sending("PATCH", patch)) : tag, all);
}));

on("DELETE", "/tags/{id}", signedIn(async (r, u) => void (await nativeJson(r, u, `/photos/tags/${(await tagIn(r, u, "tag.delete")).tag.id}`, { method: "DELETE" }))));

// ── on photos ───────────────────────────────────────────────────────────────

const has = (a: FeedAsset | undefined, tagId: string) => Boolean(a?.tags?.some((t) => t.id === tagId));

/** Puts tags on photos, or takes them off; answers the photos this person may change. */
async function assign(r: ServerRequest, u: AppUser, remove: boolean, tagIds: string[], ids: string[]): Promise<Set<string>> {
  const may = new Set<string>();
  if (tagIds.length === 0) return may;
  for (const some of chunks(ids, 500)) {
    for (const tags of chunks(tagIds, 20)) (await nativeJson<{ changed: string[] }>(r, u, `/photos/tags:${remove ? "unassign" : "assign"}`, sending("POST", { tagIds: tags, assetIds: some }))).changed.forEach((x) => may.add(x));
  }
  return may;
}

async function one(r: ServerRequest, u: AppUser, remove: boolean) {
  const { tag } = await tagIn(r, u, "tag.asset");
  const ids = assetIdsOf((await bodyOf(r.request)).ids);
  const all = [...new Set(ids)];
  const before = await viewAssets(r, u, all);
  const may = await assign(r, u, remove, [tag.id], all);
  if (remove) return each(ids, new Set([...may].filter((id) => has(before.get(id), tag.id))), () => "not_found", "not_found");
  return each(ids, new Set([...may].filter((id) => !has(before.get(id), tag.id))), (id) => (may.has(id) ? "duplicate" : "no_permission"), "duplicate");
}
on("PUT", "/tags/{id}/assets", signedIn((r, u) => one(r, u, false)));
on("DELETE", "/tags/{id}/assets", signedIn((r, u) => one(r, u, true)));

/** Many tags on many photos: how many photos it changed. What is not this person's is passed over. */
async function many(r: ServerRequest, u: AppUser, remove: boolean) {
  const b = await bodyOf(r.request);
  if (!Array.isArray(b.tagIds)) throw new ImmichError(400, "tagIds: a list of tag ids");
  const ids = [...new Set(assetIdsOf(b.assetIds, "assetIds"))];
  const mine = new Set((await list(r, u)).map((t) => t.id));
  const tagIds = [...new Set(b.tagIds.flatMap((t) => (typeof t === "string" ? (fromImmichId(t, "tag") ?? []) : [])))].filter((t) => mine.has(t));
  const before = await viewAssets(r, u, ids);
  const may = await assign(r, u, remove, tagIds, ids);
  return { count: [...may].filter((id) => tagIds.some((t) => has(before.get(id), t) === remove)).length };
}
on("PUT", "/tags/assets", signedIn((r, u) => many(r, u, false)));
on("DELETE", "/tags/assets", signedIn((r, u) => many(r, u, true)));

on("POST", "/tags/assets/search", signedIn(async (r, u) => {
  const ids = [...new Set(assetIdsOf((await bodyOf(r.request)).assetIds, "assetIds"))];
  if (ids.length === 0 || ids.length > 10_000) throw new ImmichError(400, "assetIds: 1 to 10,000 asset ids");
  const seen = await viewAssets(r, u, ids);
  if (seen.size !== ids.length) throw new ImmichError(400, "Not found or no asset.update access");
  const out = new Map<string, string[]>();
  for (const a of seen.values()) for (const t of a.tags ?? []) out.set(t.id, [...(out.get(t.id) ?? []), toImmichId(a.id)]);
  return [...out].map(([id, assetIds]) => ({ tagId: toImmichId(id), assetIds }));
}));

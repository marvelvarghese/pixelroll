import type { PhotoStack } from "@saas/contracts/photos";
import { editableAssets, newId, type IndexScope } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import { change } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { inRequest, ASSET_ID_RE, assetIdsOf, bodyOf, open, type Opened } from "./open.js";
import { assetChanges } from "./tags.js";

// Stacks (PXA-9): photos that belong together, a burst or a RAW and its JPEG,
// shown as one. A photo is in one stack at most: stacking it again moves it.
//
//   GET|POST          …/photos/stacks             {assetIds, primaryAssetId?}
//   GET|PATCH|DELETE  …/photos/stacks/{stk}       {primaryAssetId}; delete keeps the photos
//   POST              …/photos/stacks:remove      {assetIds}

export const STACKS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/stacks$/;
export const STACK_RE = /^\/v1\/organizations\/([^/]+)\/photos\/stacks\/(stk_[0-9A-HJKMNP-TV-Z]{26})$/;
export const STACKS_REMOVE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/stacks:remove$/;
const MOST = 100;

interface Row {
  id: string;
  owner_id: string;
  primary_asset_id: string;
}

async function wire(o: Opened, stack: Row): Promise<PhotoStack> {
  const ids = (await o.s.select<{ asset_id: string }>("photos_stack_asset", { stack_id: stack.id })).map((r) => r.asset_id);
  const rows = await editableAssets<AssetRow>(o.env, o.ctx, o.viewer, ids);
  // The one that stands for the stack comes first.
  rows.sort((a, b) => Number(b.id === stack.primary_asset_id) - Number(a.id === stack.primary_asset_id) || a.taken_at - b.taken_at || (a.id < b.id ? -1 : 1));
  const primary = o.viewer.scope && !rows.some((r) => r.id === stack.primary_asset_id) ? (rows[0]?.id ?? stack.primary_asset_id) : stack.primary_asset_id;
  return { id: stack.id, primaryAssetId: primary, assets: await assetViews(o.s, rows, o.viewer) };
}

/** Everyone in the library sees a photo's stack on the photo, so it has changed too. */
async function touched(s: IndexScope, assetIds: string[], now: number): Promise<D1PreparedStatement[]> {
  return assetIds.length ? assetChanges(s, await s.select<{ id: string; library_id: string }>("photos_asset", { id: { in: assetIds } }, { columns: ["id", "library_id"] }), now) : [];
}

/** Statements that take photos out of their stacks. A stack left with one photo, or without its first, is settled too. */
export async function leaving(s: IndexScope, assetIds: string[], now: number): Promise<D1PreparedStatement[]> {
  const inStacks = await s.select<{ stack_id: string }>("photos_stack_asset", { asset_id: { in: assetIds } }, { columns: ["stack_id"] });
  const stackIds = [...new Set(inStacks.map((r) => r.stack_id))];
  if (stackIds.length === 0) return [];
  const gone = new Set(assetIds);
  const [stacks, members] = await Promise.all([s.select<Row>("photos_stack", { id: { in: stackIds } }), s.select<{ asset_id: string; stack_id: string }>("photos_stack_asset", { stack_id: { in: stackIds } })]);
  const over: string[] = [];
  const out: D1PreparedStatement[] = [s.deleteStatement("photos_stack_asset", { asset_id: { in: assetIds } })];
  for (const k of stacks) {
    const left = members.filter((m) => m.stack_id === k.id && !gone.has(m.asset_id)).map((m) => m.asset_id);
    if (left.length < 2) over.push(k.id);
    else {
      if (gone.has(k.primary_asset_id)) out.push(s.updateStatement("photos_stack", { id: k.id }, { primary_asset_id: left.sort()[0]!, updated_at: now }));
      out.push(change(s, "stack", `${k.owner_id}/${k.id}`, "upsert", now));
    }
  }
  if (over.length) {
    out.push(s.deleteStatement("photos_stack_asset", { stack_id: { in: over } }), s.deleteStatement("photos_stack", { id: { in: over } }));
    for (const k of stacks) if (over.includes(k.id)) out.push(change(s, "stack", `${k.owner_id}/${k.id}`, "delete", now));
  }
  out.push(...(await touched(s, members.map((m) => m.asset_id), now)));
  return out;
}

export async function handleStacks(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  if (request.method === "GET") {
    const rows = await o.s.select<Row>("photos_stack", { owner_id: actorId }, { orderBy: [["id", "desc"]], limit: 200 });
    const all = await Promise.all(rows.map((r) => wire(o, r)));
    // Of a request about some libraries, one photo of a stack is no stack.
    return successResponse(o.viewer.scope ? all.filter((k) => k.assets.length > 1) : all, requestId);
  }
  const b = await bodyOf(request);
  const assetIds = assetIdsOf(b.assetIds, MOST);
  const primary = b.primaryAssetId ?? assetIds?.[0];
  if (!assetIds || assetIds.length < 2 || typeof primary !== "string" || !assetIds.includes(primary)) return errorResponse("validation_failed", `assetIds: 2 to ${MOST}; primaryAssetId: one of them`, 400, requestId);
  if ((await editableAssets<AssetRow>(env, o.ctx, o.viewer, assetIds)).filter((a) => a.trashed_at === null).length !== assetIds.length) return errorResponse("asset_not_found", "Only photos of yours can be stacked", 404, requestId);
  const now = Date.now();
  const stack: Row = { id: newId("stk", now), owner_id: actorId, primary_asset_id: primary };
  await o.s.atomically([
    ...(await leaving(o.s, assetIds, now)),
    o.s.insertStatement("photos_stack", { ...stack, created_at: now, updated_at: now }),
    o.s.insertManyStatement("photos_stack_asset", assetIds.map((asset_id) => ({ asset_id, stack_id: stack.id }))),
    change(o.s, "stack", `${actorId}/${stack.id}`, "upsert", now),
    ...(await touched(o.s, assetIds, now)),
  ]);
  return successResponse(await wire(o, stack), requestId, 201);
}

export async function handleStack(request: Request, env: Env, org: string, stackId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const stack = await o.s.first<Row>("photos_stack", { id: stackId, owner_id: actorId });
  if (!stack || (o.viewer.scope && (await wire(o, stack)).assets.length === 0)) return errorResponse("not_found", "No such stack", 404, requestId);
  const now = Date.now();
  const members = request.method === "GET" ? [] : (await o.s.select<{ asset_id: string }>("photos_stack_asset", { stack_id: stackId }, { columns: ["asset_id"] })).map((r) => r.asset_id);
  if (request.method === "DELETE") {
    // Through a server that shows only some of its photos, only those leave it.
    const here = await inRequest(o, members);
    if (here.size < members.length) {
      await o.s.atomically(await leaving(o.s, [...here], now));
      return successResponse({ id: stackId, deleted: true }, requestId);
    }
    await o.s.atomically([o.s.deleteStatement("photos_stack_asset", { stack_id: stackId }), o.s.deleteStatement("photos_stack", { id: stackId }), change(o.s, "stack", `${actorId}/${stackId}`, "delete", now), ...(await touched(o.s, members, now))]);
    return successResponse({ id: stackId, deleted: true }, requestId);
  }
  if (request.method === "PATCH") {
    const { primaryAssetId } = await bodyOf(request);
    if (typeof primaryAssetId !== "string" || !ASSET_ID_RE.test(primaryAssetId) || !(await o.s.first("photos_stack_asset", { stack_id: stackId, asset_id: primaryAssetId })) || !(await inRequest(o, [primaryAssetId])).has(primaryAssetId)) return errorResponse("validation_failed", "primaryAssetId: a photo in the stack", 400, requestId);
    await o.s.atomically([o.s.updateStatement("photos_stack", { id: stackId }, { primary_asset_id: primaryAssetId, updated_at: now }), change(o.s, "stack", `${actorId}/${stackId}`, "upsert", now), ...(await touched(o.s, members, now))]);
    stack.primary_asset_id = primaryAssetId;
  }
  return successResponse(await wire(o, stack), requestId);
}

export async function handleStacksRemove(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const assetIds = assetIdsOf((await bodyOf(request)).assetIds);
  if (!assetIds?.length) return errorResponse("validation_failed", "assetIds: 1 to 500", 400, requestId);
  const mine = await editableAssets<AssetRow>(env, o.ctx, o.viewer, assetIds);
  const now = Date.now();
  const out = await leaving(o.s, mine.map((a) => a.id), now);
  if (out.length) await o.s.atomically(out);
  return successResponse({ removed: mine.map((a) => a.id) }, requestId);
}

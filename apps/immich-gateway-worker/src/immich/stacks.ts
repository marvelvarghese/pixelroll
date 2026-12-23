import type { PhotoStack } from "@saas/contracts/photos";
import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { assetIdsOf, assetResponse, viewAssets } from "./assets.js";
import type { AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, ImmichError } from "./http.js";
import { nativeJson, sending } from "./native.js";
import { on, type ServerRequest } from "./surface.js";

// Stacks (PXK-6), on the native ones.

async function wires(r: ServerRequest, u: AppUser, stacks: PhotoStack[]) {
  const seen = await viewAssets(r, u, [...new Set(stacks.flatMap((k) => k.assets.map((a) => a.id)))]);
  return stacks.map((k) => ({ id: toImmichId(k.id), primaryAssetId: toImmichId(k.primaryAssetId), assets: k.assets.flatMap((a) => (seen.has(a.id) ? [assetResponse(seen.get(a.id)!)] : [])) }));
}

async function stackOf(r: ServerRequest, u: AppUser, need: string, uuid: string = r.params.id!): Promise<PhotoStack> {
  const id = fromImmichId(uuid, "stk");
  const stack = id && (await nativeJson<PhotoStack>(r, u, `/photos/stacks/${id}`).catch((err: { status?: number }) => {
    if (err.status === 404) return null;
    throw err;
  }));
  if (!stack || stack.assets.length < 2) throw new ImmichError(400, `Not found or no ${need} access`);
  return stack;
}

on("GET", "/stacks", signedIn(async (r, u) => {
  const primary = r.url.searchParams.get("primaryAssetId");
  const all = await nativeJson<PhotoStack[]>(r, u, "/photos/stacks");
  return wires(r, u, primary === null ? all : all.filter((k) => toImmichId(k.primaryAssetId) === primary));
}));

on("POST", "/stacks", signedIn(async (r, u) => {
  const ids = [...new Set(assetIdsOf((await bodyOf(r.request)).assetIds, "assetIds"))];
  if (ids.length < 2) throw new ImmichError(400, "assetIds: 2 or more asset ids");
  // Immich joins a stack that one of these photos is in; natively the photo would leave it.
  const seen = await viewAssets(r, u, ids);
  const joined = new Set(ids);
  for (const id of new Set([...seen.values()].flatMap((a) => a.stack?.id ?? []))) for (const a of (await stackOf(r, u, "stack.read", toImmichId(id))).assets) joined.add(a.id);
  const made = await nativeJson<PhotoStack>(r, u, "/photos/stacks", sending("POST", { assetIds: [...joined], primaryAssetId: ids[0] })).catch((err: { status?: number }) => {
    throw err.status === 404 ? new ImmichError(400, "Not found or no asset.update access") : err;
  });
  return (await wires(r, u, [made]))[0];
}));

on("GET", "/stacks/{id}", signedIn(async (r, u) => (await wires(r, u, [await stackOf(r, u, "stack.read")]))[0]));

on("PATCH", "/stacks/{id}", signedIn(async (r, u) => {
  const stack = await stackOf(r, u, "stack.update");
  const { primaryAssetId: given } = await bodyOf(r.request);
  if (given === undefined) return (await wires(r, u, [stack]))[0];
  const id = typeof given === "string" ? fromImmichId(given, "ast") : null;
  if (!stack.assets.some((a) => a.id === id)) throw new ImmichError(400, "Primary asset must be in the stack");
  return (await wires(r, u, [await nativeJson<PhotoStack>(r, u, `/photos/stacks/${stack.id}`, sending("PATCH", { primaryAssetId: id }))]))[0];
}));

/** The photos stay. */
const undo = (r: ServerRequest, u: AppUser, k: PhotoStack) => nativeJson(r, u, `/photos/stacks/${k.id}`, { method: "DELETE" });
on("DELETE", "/stacks/{id}", signedIn(async (r, u) => void (await undo(r, u, await stackOf(r, u, "stack.delete")))));
on("DELETE", "/stacks", signedIn(async (r, u) => {
  const { ids } = await bodyOf(r.request);
  if (!Array.isArray(ids) || ids.length > 200) throw new ImmichError(400, "ids: up to 200 stack ids");
  const stacks = [];
  for (const id of new Set(ids)) stacks.push(await stackOf(r, u, "stack.delete", String(id)));
  for (const k of stacks) await undo(r, u, k);
}));

on("DELETE", "/stacks/{id}/assets/{assetId}", signedIn(async (r, u) => {
  const stack = await stackOf(r, u, "stack.update");
  const id = fromImmichId(r.params.assetId!, "ast");
  if (!stack.assets.some((a) => a.id === id)) throw new ImmichError(400, "Asset not in stack");
  if (stack.primaryAssetId === id) throw new ImmichError(400, "Cannot remove stack's primary asset");
  await nativeJson(r, u, "/photos/stacks:remove", sending("POST", { assetIds: [id] }));
}));

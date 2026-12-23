import { indexScope, resolveTenant, viewerOf, type IndexScope, type TenantContext, type Viewer } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse } from "./http.js";

/** What every photos route starts from: the workspace's tenant, its index, and what this person may see. */
export interface Opened {
  env: Env;
  ctx: TenantContext;
  s: IndexScope;
  viewer: Viewer;
  requestId: string;
}

/** The router has checked that the actor belongs to the workspace. */
export async function open(env: Env, org: string, actorId: string, requestId: string): Promise<Opened | Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Photos is not set up for this workspace", 404, requestId);
  return { env, ctx, s: indexScope(env, ctx), viewer: await viewerOf(env, ctx), requestId };
}

/** `open`, for a route about one library. A library that is not theirs is not found; a viewer cannot change one. */
export async function openLibrary(env: Env, org: string, libraryId: string, actorId: string, requestId: string, need: "read" | "write" = "read"): Promise<Opened | Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const role = o.viewer.libraries.get(libraryId);
  if (!role) return errorResponse("not_found", "No such library", 404, requestId);
  if (need === "write" && role === "viewer") return errorResponse("library_forbidden", "You can only look at this library", 403, requestId);
  return o;
}

/** Of these photos, those the request is about: all of them, unless it is about some libraries only. */
export async function inRequest(o: Opened, assetIds: string[]): Promise<Set<string>> {
  const { scope } = o.viewer;
  if (!scope || assetIds.length === 0) return new Set(assetIds);
  const [all, here] = [[...new Set(assetIds)], new Set<string>()];
  for (let i = 0; i < all.length; i += 5000) for (const r of await o.s.select<{ id: string }>("photos_asset", { id: { in: all.slice(i, i + 5000) }, library_id: { in: [...scope] } }, { columns: ["id"] })) here.add(r.id);
  return here;
}

/** Whether the request is about this library: it is about all of them, unless it says which. */
export const inScope = (o: Opened, libraryId: string): boolean => o.viewer.scope?.includes(libraryId) ?? true;

export async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const b: unknown = await request.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

export const ASSET_ID_RE = /^ast_[0-9A-HJKMNP-TV-Z]{26}$/;
export const USER_ID_RE = /^[a-z]{2,4}_[0-9A-Za-z_-]{1,64}$/;

/** Up to `most` asset ids, each once; null for anything else. */
export function assetIdsOf(v: unknown, most = 500): string[] | null {
  return Array.isArray(v) && v.length <= most && v.every((i) => typeof i === "string" && ASSET_ID_RE.test(i)) ? [...new Set(v as string[])] : null;
}

export const iso = (ms: number): string => new Date(ms).toISOString();

/** A page's cursor: when its last photo was taken, and which it was. */
const CURSOR_RE = /^(-?\d{1,16})\.(ast_[0-9A-HJKMNP-TV-Z]{26})$/;
export function readCursor(given: string | null): { takenAt: number; id: string } | null | "bad" {
  if (given === null) return null;
  const m = CURSOR_RE.exec(given);
  return m ? { takenAt: Number(m[1]), id: m[2]! } : "bad";
}
export const cursorAfter = (rows: { id: string; taken_at: number }[], limit: number): string | null => (rows.length === limit ? `${rows.at(-1)!.taken_at}.${rows.at(-1)!.id}` : null);
export const badCursor = (requestId: string): Response => errorResponse("validation_failed", "cursor: from the page before", 400, requestId);

export const pageResponse = <T>(data: T, cursor: string | null, requestId: string): Response => Response.json({ data, meta: { requestId, cursor } });

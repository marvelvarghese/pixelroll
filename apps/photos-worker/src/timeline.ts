import type { TimelineBucket } from "@saas/contracts/photos";
import { AssetQuery, type AssetFilter } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { monthRange } from "./library.js";
import { badCursor, cursorAfter, open, pageResponse, readCursor, USER_ID_RE, type Opened } from "./open.js";
import { timelinePartners } from "./partners.js";

// A person's timeline across their libraries (photos-api design §2), with their
// partners' photos in it if they want them, or one partner's alone.
//
//   GET …/photos/timeline/buckets             ?library=&partners=true&owner=&visibility=&favourite=&kind=image|video&tag=&stacks=collapse&covers=true
//   GET …/photos/timeline/buckets/{YYYY-MM}   the same but for covers, and order=asc&cursor=

export const TIMELINE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/timeline\/buckets$/;
export const TIMELINE_BUCKET_RE = /^\/v1\/organizations\/([^/]+)\/photos\/timeline\/buckets\/(\d{4}-(?:0[1-9]|1[0-2]))$/;
const PAGE = 200;
/** What a person calls a photo is any still picture, one that moves for a second too. */
const KINDS: Record<string, string[]> = { image: ["image", "raw", "live"], video: ["video"] };
const VISIBILITY = new Set(["timeline", "archive", "locked"]);

/** What a timeline's query asks for, or why it cannot be. */
async function filterOf(o: Opened, q: URLSearchParams): Promise<AssetFilter | Response> {
  const bad = (what: string) => errorResponse("validation_failed", what, 400, o.requestId);
  const [library, owner, visibility, favourite] = [q.get("library"), q.get("owner"), q.get("visibility") ?? "timeline", q.get("favourite")];
  if (library !== null && !o.viewer.libraries.has(library)) return errorResponse("not_found", "No such library", 404, o.requestId);
  if (!VISIBILITY.has(visibility)) return bad("visibility: timeline, archive or locked");
  if (favourite !== null && favourite !== "true" && favourite !== "false") return bad("favourite: true or false");
  const filter: AssetFilter = {
    userId: o.ctx.actorId,
    libraryIds: library ? [library] : [...o.viewer.libraries.keys()],
    visibility: visibility as NonNullable<AssetFilter["visibility"]>,
    ...(favourite === null ? {} : { favourite: favourite === "true" }),
  };
  const tag = q.get("tag");
  if (tag !== null) filter.tag = tag;
  const kind = q.get("kind");
  if (kind !== null && !Object.hasOwn(KINDS, kind)) return bad("kind: image or video");
  if (kind !== null) filter.kinds = KINDS[kind]!;
  const stacks = q.get("stacks");
  if (stacks !== null && stacks !== "collapse") return bad("stacks: collapse, or leave it out");
  if (stacks) filter.collapse = true;
  if (owner !== null && owner !== o.ctx.actorId) {
    // Which are their favourites is their own business.
    if (favourite !== null) return bad("favourite: only for your own photos");
    if (!USER_ID_RE.test(owner) || !(await o.s.first("photos_partner", { sharer_id: owner, shared_with_id: o.ctx.actorId }))) return errorResponse("not_found", "They do not share their photos with you", 404, o.requestId);
    return { ...filter, libraryIds: [], partnerIds: [owner] };
  }
  if (q.get("partners") === "true" && tag === null && visibility === "timeline" && favourite === null && library === null) filter.partnerIds = await timelinePartners(o);
  return filter;
}

export async function handleTimeline(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const q = new URL(request.url).searchParams;
  const filter = await filterOf(o, q);
  if (filter instanceof Response) return filter;
  const covers = q.get("covers");
  if (covers !== null && covers !== "true" && covers !== "false") return errorResponse("validation_failed", "covers: true or false", 400, requestId);
  if (covers === "true") {
    const rows = await new AssetQuery(env, o.ctx).bucketCovers(filter);
    return successResponse(rows.map((r): TimelineBucket => ({ bucket: r.bucket, count: r.n, coverAssetId: r.cover })), requestId);
  }
  const rows = await new AssetQuery(env, o.ctx).buckets(filter);
  return successResponse(rows.map((r): TimelineBucket => ({ bucket: r.bucket, count: r.n })), requestId);
}

export async function handleTimelineBucket(request: Request, env: Env, org: string, bucket: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const q = new URL(request.url).searchParams;
  const filter = await filterOf(o, q);
  if (filter instanceof Response) return filter;
  const order = q.get("order") ?? "desc";
  if (order !== "asc" && order !== "desc") return errorResponse("validation_failed", "order: asc or desc", 400, requestId);
  const after = readCursor(q.get("cursor"));
  if (after === "bad") return badCursor(requestId);
  const rows = await new AssetQuery(env, o.ctx).page<AssetRow>({ ...filter, ...monthRange(bucket) }, { order, limit: PAGE, after });
  return pageResponse(await assetViews(o.s, rows, o.viewer), cursorAfter(rows, PAGE), requestId);
}

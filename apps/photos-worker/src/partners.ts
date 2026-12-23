import type { PhotoPartners } from "@saas/contracts/photos";
import { isMember } from "./access.js";
import { change } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { bodyOf, iso, open, type Opened } from "./open.js";

// Partners (PXA-8): someone who sees all of a person's timeline, now and from
// now on. The person who shares decides whether; the other decides whether
// those photos appear among their own.
//
//   GET           …/photos/partners
//   PUT|DELETE    …/photos/partners/{usr}     I share with them; or no longer
//   PATCH         …/photos/partners/{usr}     {inTimeline}: they share with me

export const PARTNERS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/partners$/;
export const PARTNER_RE = /^\/v1\/organizations\/([^/]+)\/photos\/partners\/([a-z]{2,4}_[0-9A-Za-z_-]{1,64})$/;

interface Row {
  sharer_id: string;
  shared_with_id: string;
  in_timeline: number;
  created_at: number;
}

const changed = (o: Opened, sharer: string, other: string, op: "upsert" | "delete", now: number) => change(o.s, "partner", `${sharer}/${other}`, op, now);

export async function handlePartners(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const [to, from] = await Promise.all([o.s.select<Row>("photos_partner", { sharer_id: actorId }), o.s.select<Row>("photos_partner", { shared_with_id: actorId })]);
  const data: PhotoPartners = {
    sharedWith: to.map((r) => ({ userId: r.shared_with_id, since: iso(r.created_at) })),
    sharedBy: from.map((r) => ({ userId: r.sharer_id, inTimeline: r.in_timeline === 1, since: iso(r.created_at) })),
  };
  return successResponse(data, requestId);
}

export async function handlePartner(request: Request, env: Env, org: string, userId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const now = Date.now();
  if (request.method === "PATCH") {
    const { inTimeline } = await bodyOf(request);
    if (typeof inTimeline !== "boolean") return errorResponse("validation_failed", "inTimeline: true or false", 400, requestId);
    const key = { sharer_id: userId, shared_with_id: actorId };
    if (!(await o.s.first("photos_partner", key))) return errorResponse("not_found", "They do not share their photos with you", 404, requestId);
    await o.s.atomically([o.s.updateStatement("photos_partner", key, { in_timeline: inTimeline ? 1 : 0 }), changed(o, userId, actorId, "upsert", now)]);
    return successResponse({ userId, inTimeline }, requestId);
  }
  const key = { sharer_id: actorId, shared_with_id: userId };
  if (request.method === "DELETE") {
    if (!(await o.s.first("photos_partner", key))) return errorResponse("not_found", "You do not share your photos with them", 404, requestId);
    await o.s.atomically([o.s.deleteStatement("photos_partner", key), changed(o, actorId, userId, "delete", now)]);
    return successResponse({ userId, removed: true }, requestId);
  }
  if (userId === actorId) return errorResponse("validation_failed", "You see your own photos already", 400, requestId);
  if (!(await isMember(env.MEMBERSHIP_WORKER, userId, org, requestId))) return errorResponse("not_found", "No such person in this workspace", 404, requestId);
  const was = await o.s.first<Row>("photos_partner", key);
  if (!was) await o.s.atomically([o.s.upsertStatement("photos_partner", ["tenant_id", "sharer_id", "shared_with_id"], { ...key, created_at: now }), changed(o, actorId, userId, "upsert", now)]);
  return successResponse({ userId, since: iso(was?.created_at ?? now) }, requestId, was ? 200 : 201);
}

/** The partners whose photos this person has among their own. */
export async function timelinePartners(o: Opened): Promise<string[]> {
  return (await o.s.select<{ sharer_id: string }>("photos_partner", { shared_with_id: o.ctx.actorId, in_timeline: 1 }, { columns: ["sharer_id"] })).map((r) => r.sharer_id);
}

import type { PhotoMemory } from "@saas/contracts/photos";
import { AssetQuery } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import { change } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { bodyOf, open, type Opened } from "./open.js";

// Memories (PXA-10): what was photographed on this day in years past. Worked
// out when asked for, from the days as the cameras' clocks had them, so nothing
// has to run at night and a new import is remembered at once. What a person
// says about one (keep it, hide it, seen) is kept.
//
//   GET    …/photos/memories              ?date=YYYY-MM-DD (default: today, UTC)
//   GET    …/photos/memories:saved
//   PATCH  …/photos/memories/{YYYY-MM-DD}   {saved?, hidden?, seen?}

export const MEMORIES_RE = /^\/v1\/organizations\/([^/]+)\/photos\/memories$/;
export const MEMORIES_SAVED_RE = /^\/v1\/organizations\/([^/]+)\/photos\/memories:saved$/;
export const MEMORY_RE = /^\/v1\/organizations\/([^/]+)\/photos\/memories\/(\d{4}-\d{2}-\d{2})$/;
const YEARS = 100;
/** Photos shown of one day. */
const PER_DAY = 40;
const DAY = 86_400_000;
/** Clocks on Earth are 12 hours behind UTC to 14 ahead, so a local day lies within this around the UTC one. */
const AHEAD = 14 * 3_600_000;
const BEHIND = 12 * 3_600_000;

interface Kept {
  day: string;
  saved: number;
  hidden: number;
  seen_at: number | null;
}

/** Midnight UTC of a day that exists, else null. */
function dayOf(s: string): number | null {
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(s) ? t : null;
}

/** The same day in every year before; 29 February only where there is one. */
export function daysBefore(date: string, years = YEARS): string[] {
  const [y, rest] = [Number(date.slice(0, 4)), date.slice(4)];
  return Array.from({ length: years }, (_, i) => `${String(y - 1 - i).padStart(4, "0")}${rest}`).filter((d) => dayOf(d) !== null);
}

async function remembered(env: Env, o: Opened, days: string[], kept: Map<string, Kept>): Promise<PhotoMemory[]> {
  const at = days.map((day) => ({ day, from: dayOf(day)! - AHEAD, before: dayOf(day)! + DAY + BEHIND }));
  const rows = await new AssetQuery(env, o.ctx).days<AssetRow>({ userId: o.ctx.actorId, libraryIds: [...o.viewer.libraries.keys()], visibility: "timeline", collapse: true }, at, PER_DAY);
  const views = await assetViews(o.s, rows, o.viewer);
  return [...new Set(rows.map((r) => r.day))].map((day) => ({ day, saved: kept.get(day)?.saved === 1, seen: Boolean(kept.get(day)?.seen_at), assets: views.filter((_, i) => rows[i]!.day === day) }));
}

export async function handleMemories(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const date = new URL(request.url).searchParams.get("date") ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || dayOf(date) === null) return errorResponse("validation_failed", "date: YYYY-MM-DD", 400, requestId);
  const days = daysBefore(date);
  const kept = new Map((await o.s.select<Kept>("photos_memory", { owner_id: actorId, day: { in: days } })).map((k) => [k.day, k]));
  return successResponse(await remembered(env, o, days.filter((d) => kept.get(d)?.hidden !== 1), kept), requestId);
}

export async function handleSavedMemories(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const rows = await o.s.select<Kept>("photos_memory", { owner_id: actorId, saved: 1, hidden: 0 }, { orderBy: [["day", "desc"]], limit: 100 });
  return successResponse(rows.length ? await remembered(env, o, rows.map((r) => r.day), new Map(rows.map((r) => [r.day, r]))) : [], requestId);
}

export async function handleMemory(request: Request, env: Env, org: string, day: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const given = (["saved", "hidden", "seen"] as const).filter((k) => b[k] !== undefined);
  if (dayOf(day) === null || given.length === 0 || given.some((k) => typeof b[k] !== "boolean")) return errorResponse("validation_failed", "saved, hidden, seen: true or false", 400, requestId);
  const now = Date.now();
  const was = await o.s.first<Kept>("photos_memory", { owner_id: actorId, day });
  const next = {
    saved: b.saved === undefined ? (was?.saved ?? 0) : Number(b.saved),
    hidden: b.hidden === undefined ? (was?.hidden ?? 0) : Number(b.hidden),
    seen_at: b.seen === undefined ? (was?.seen_at ?? null) : b.seen ? (was?.seen_at ?? now) : null,
  };
  await o.s.atomically([
    o.s.upsertStatement("photos_memory", ["tenant_id", "owner_id", "day"], { owner_id: actorId, day, ...next, updated_at: now }),
    change(o.s, "memory", `${actorId}/${day}`, "upsert", now),
  ]);
  return successResponse({ day, saved: next.saved === 1, hidden: next.hidden === 1, seen: next.seen_at !== null }, requestId);
}

import type { PhotoMemory } from "@saas/contracts/photos";
import { assetResponse, viewAssets } from "./assets.js";
import { userUuid, type AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, flag, ImmichError } from "./http.js";
import { nativeJson, sending } from "./native.js";
import { on, type ServerRequest } from "./surface.js";

// Memories (PXK-6): "on this day", which the native API works out when asked.
// One is a day of a person's, so its id here is that day: no list has two.

const ID_RE = /^6d656d6f-7279-4000-8000-0000(\d{4})(\d{2})(\d{2})$/;
export const memoryId = (day: string) => `6d656d6f-7279-4000-8000-0000${day.replace(/-/g, "")}`;
const midnight = (day: string) => `${day}T00:00:00.000Z`;
const real = (day: string) => {
  const t = Date.parse(midnight(day));
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(day);
};
const today = () => new Date().toISOString().slice(0, 10);

/** `on` is the day it is remembered on: this year's. */
async function wires(r: ServerRequest, u: AppUser, all: PhotoMemory[], on?: string) {
  const seen = await viewAssets(r, u, [...new Set(all.flatMap((m) => m.assets.map((a) => a.id)))]);
  return all.map((m) => ({
    id: memoryId(m.day), createdAt: midnight(m.day), updatedAt: midnight(m.day), memoryAt: midnight(m.day), ...(m.seen ? { seenAt: midnight(on ?? today()) } : {}), ...(on ? { showAt: midnight(on), hideAt: `${on}T23:59:59.999Z` } : {}),
    ownerId: userUuid(u.userId), type: "on_this_day", data: { year: Number(m.day.slice(0, 4)) }, isSaved: m.saved, assets: m.assets.flatMap((a) => (seen.has(a.id) ? [assetResponse(seen.get(a.id)!)] : [])),
  }));
}

const onDay = (r: ServerRequest, u: AppUser, date: string) => nativeJson<PhotoMemory[]>(r, u, `/photos/memories?date=${date}`);

async function search(r: ServerRequest, u: AppUser): Promise<{ all: PhotoMemory[]; on?: string }> {
  const q = r.url.searchParams;
  const [date, saved, id] = [q.get("for")?.slice(0, 10), flag(q, "isSaved"), q.get("id")];
  if (date !== undefined && !real(date)) throw new ImmichError(400, "for: a date");
  // None is ever in the trash, waits to be shown, or is of a birthday.
  if (flag(q, "isTrashed") || flag(q, "isUpcoming") || (q.get("type") ?? "on_this_day") !== "on_this_day") return { all: [] };
  const on = date ?? (saved ? undefined : today());
  let all = saved && !date ? await nativeJson<PhotoMemory[]>(r, u, "/photos/memories:saved") : await onDay(r, u, on!);
  // Not asked about a day: those kept from other days too.
  if (!date && saved === undefined) all = [...all, ...(await nativeJson<PhotoMemory[]>(r, u, "/photos/memories:saved")).filter((m) => !all.some((x) => x.day === m.day))];
  all = all.filter((m) => m.assets.length > 0 && (saved === undefined || m.saved === saved) && (id === null || memoryId(m.day) === id));
  if (q.get("order") === "asc") all.reverse();
  const size = Number(q.get("size") ?? 0);
  const page = Math.max(1, Number(q.get("page") ?? 1));
  return { all: Number.isInteger(size) && size > 0 && Number.isInteger(page) ? all.slice((page - 1) * size, page * size) : all, ...(date ? { on: date } : {}) };
}

on("GET", "/memories", signedIn(async (r, u) => {
  const { all, on: day } = await search(r, u);
  return wires(r, u, all, day);
}));
on("GET", "/memories/statistics", signedIn(async (r, u) => ({ total: (await search(r, u)).all.length })));

/** The memory in the path: the same day, some year after, remembers it. */
async function memoryIn(r: ServerRequest, u: AppUser, need: string): Promise<PhotoMemory> {
  const m = ID_RE.exec(r.params.id!);
  const day = m && `${m[1]}-${m[2]}-${m[3]}`;
  if (day && real(day)) {
    for (let y = Number(m[1]) + 1; y <= Number(m[1]) + 8; y++) {
      const date = `${String(y).padStart(4, "0")}-${m[2]}-${m[3]}`;
      if (!real(date)) continue;
      const found = (await onDay(r, u, date)).find((x) => x.day === day && x.assets.length > 0);
      if (found) return found;
      break;
    }
  }
  throw new ImmichError(400, `Not found or no ${need} access`);
}

on("GET", "/memories/{id}", signedIn(async (r, u) => (await wires(r, u, [await memoryIn(r, u, "memory.read")]))[0]));

on("PATCH", "/memories/{id}", signedIn(async (r, u) => {
  const memory = await memoryIn(r, u, "memory.update");
  const b = await bodyOf(r.request);
  if (b.isSaved !== undefined && typeof b.isSaved !== "boolean") throw new ImmichError(400, "isSaved: true or false");
  const patch = { ...(b.isSaved === undefined ? {} : { saved: b.isSaved }), ...(b.seenAt === undefined ? {} : { seen: Boolean(b.seenAt) }) };
  const now = Object.keys(patch).length ? await nativeJson<{ saved: boolean; seen: boolean }>(r, u, `/photos/memories/${memory.day}`, sending("PATCH", patch)) : memory;
  return (await wires(r, u, [{ ...memory, saved: now.saved, seen: now.seen }]))[0];
}));

/** It is not shown again. The photos stay. */
on("DELETE", "/memories/{id}", signedIn(async (r, u) => void (await nativeJson(r, u, `/photos/memories/${(await memoryIn(r, u, "memory.delete")).day}`, sending("PATCH", { hidden: true })))));

// Which photos are in a memory follows from their dates.
const fixed = signedIn(() => {
  throw new ImmichError(400, "PixelRoll makes memories from when photos were taken. Make an album to choose the photos yourself.");
});
on("POST", "/memories", fixed);
on("PUT", "/memories/{id}/assets", fixed);
on("DELETE", "/memories/{id}/assets", fixed);

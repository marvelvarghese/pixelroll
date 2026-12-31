// What the page of photos shows, as its address says it: how far back one
// looks, which photos, and where. No React.

export type Reach = "years" | "months" | "all";
export type Only = "favourites" | "videos";

export interface Look {
  reach: Reach;
  only: readonly Only[];
  /** A year, or a month, to begin at. */
  at: string | null;
}

export const REACHES: readonly { id: Reach; label: string }[] = [
  { id: "years", label: "Years" },
  { id: "months", label: "Months" },
  { id: "all", label: "All" },
];
export const ONLY: readonly { id: Only; label: string }[] = [
  { id: "favourites", label: "Favourites" },
  { id: "videos", label: "Videos" },
];

interface Params {
  get(name: string): string | null;
}

export function lookOf(q: Params): Look {
  const view = q.get("view");
  const only = (q.get("only") ?? "").split(",");
  const at = q.get("at");
  return {
    reach: view === "years" || view === "months" ? view : "all",
    only: ONLY.map((o) => o.id).filter((o) => only.includes(o)),
    at: at && /^\d{4}(-(0[1-9]|1[0-2]))?$/.test(at) ? at : null,
  };
}

/** An address of the page with another look; whose photos they are stays. */
export function lookAddress(from: string, change: Partial<Look>): string {
  const url = new URL(from);
  const now = { ...lookOf(url.searchParams), at: null, ...change };
  const put = (name: string, value: string | null) => (value ? url.searchParams.set(name, value) : url.searchParams.delete(name));
  put("view", now.reach === "all" ? null : now.reach);
  put("only", now.only.length ? ONLY.map((o) => o.id).filter((o) => now.only.includes(o)).join(",") : null);
  put("at", now.at);
  put("photo", null);
  return `${url.pathname}${url.search.replace(/%2C/g, ",")}`;
}

export const onlyWords = (only: readonly Only[]): string => ONLY.filter((o) => only.includes(o.id)).map((o) => o.label).join(", ");
export const noneWords = (only: readonly Only[]): string => (only.length > 1 ? "No favourite videos yet" : only[0] === "videos" ? "No videos yet" : "No favourites yet");

export interface Time {
  /** YYYY or YYYY-MM */
  id: string;
  count: number;
  cover: string | null;
}

/** Months gathered into their years, in the same order; the first with a picture stands for the year. */
export function yearsOf(months: readonly { bucket: string; count: number; coverAssetId?: string | null }[], newestLast = false): Time[] {
  const years = new Map<string, Time>();
  for (const m of months) {
    const id = m.bucket.slice(0, 4);
    const y = years.get(id) ?? { id, count: 0, cover: null };
    years.set(id, { id, count: y.count + m.count, cover: newestLast ? (m.coverAssetId ?? y.cover) : (y.cover ?? m.coverAssetId ?? null) });
  }
  return [...years.values()];
}

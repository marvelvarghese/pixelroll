// A search as the page's address has it, and as the API wants it. No React.

import type { PhotoSearch } from "@saas/contracts/photos";

export interface SearchForm {
  q: string;
  kind: "" | "image" | "video";
  from: string;
  to: string;
  camera: string;
  city: string;
  country: string;
  tag: string;
  favourite: boolean;
  loose: boolean;
}
export const NO_SEARCH: SearchForm = { q: "", kind: "", from: "", to: "", camera: "", city: "", country: "", tag: "", favourite: false, loose: false };
const WORDS = ["q", "from", "to", "camera", "city", "country", "tag"] as const;
const DAY = /^\d{4}-\d\d-\d\d$/;

export function readSearch(p: { get(k: string): string | null }): SearchForm {
  const f: SearchForm = { ...NO_SEARCH, favourite: p.get("favourite") === "1", loose: p.get("loose") === "1" };
  for (const k of WORDS) f[k] = p.get(k)?.trim() ?? "";
  if (!DAY.test(f.from)) f.from = "";
  if (!DAY.test(f.to)) f.to = "";
  const kind = p.get("kind");
  f.kind = kind === "image" || kind === "video" ? kind : "";
  return f;
}

export function writeSearch(f: SearchForm): string {
  const p = new URLSearchParams();
  for (const k of [...WORDS, "kind"] as const) if (f[k].trim()) p.set(k, f[k].trim());
  if (f.favourite) p.set("favourite", "1");
  if (f.loose) p.set("loose", "1");
  return p.toString();
}

/** Null when nothing is asked for. */
export function searchOf(f: SearchForm): PhotoSearch | null {
  const s: PhotoSearch = {
    ...(f.q ? { query: f.q } : {}),
    ...(f.kind ? { kinds: f.kind === "video" ? ["video"] : ["image", "raw", "live"] } : {}),
    ...(f.from ? { takenAfter: `${f.from}T00:00:00.000Z` } : {}),
    // The whole of the last day too.
    ...(f.to ? { takenBefore: new Date(Date.parse(`${f.to}T00:00:00.000Z`) + 86_400_000).toISOString() } : {}),
    ...(f.camera ? { model: f.camera } : {}),
    ...(f.city ? { city: f.city } : {}),
    ...(f.country ? { country: f.country } : {}),
    ...(f.tag ? { tag: f.tag } : {}),
    ...(f.favourite ? { favourite: true } : {}),
    ...(f.loose ? { notInAlbum: true } : {}),
  };
  return Object.keys(s).length ? s : null;
}

/** How many filters are on, beside the words. */
export const filtersOn = (f: SearchForm): number => [f.kind, f.from, f.to, f.camera, f.city || f.country, f.tag, f.favourite, f.loose].filter(Boolean).length;

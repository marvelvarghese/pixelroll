// A photo in words: its date, its name for people who cannot see it. No React.

import type { PhotoAsset, PhotoAssetDetail } from "@saas/contracts/photos";
import { copiesLabel, copiesTone, formatBytes } from "./photos";

const LONG: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" };

/** The day, as the timeline's months have it. */
export const dayOf = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { ...LONG, timeZone: "UTC" });

/** The day a moment falls on where the reader is. */
export const dayHere = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", LONG);

/** "14 May 2023, 18:04", by the clock where it was taken. */
export function takenText(a: PhotoAsset, details?: PhotoAssetDetail["details"]): string {
  const local = details?.localTime ? `${details.localTime}Z` : a.takenAt;
  return new Date(local).toLocaleString("en-GB", { ...LONG, hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
}

export function lengthOf(ms: number | null): string {
  if (!ms) return "";
  const s = Math.max(1, Math.round(ms / 1000));
  const [h, m] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)];
  return `${h ? `${h}:` : ""}${h ? String(m).padStart(2, "0") : m}:${String(s % 60).padStart(2, "0")}`;
}

const KIND: Record<PhotoAsset["kind"], string> = { image: "Photo", video: "Video", raw: "Raw photo", live: "Live photo" };
export const kindOf = (a: PhotoAsset): string => (a.playback !== null ? "Video" : a.motion ? "Live photo" : KIND[a.kind]);

/** What a screen reader says for a photo in a grid. */
export function photoName(a: PhotoAsset): string {
  return [
    `${kindOf(a)}, ${dayOf(a.takenAt)}`,
    a.originalName,
    a.stack ? `${a.stack.count} in a stack` : null,
    a.favourite ? "favourite" : null,
    copiesTone(a.copies) === "ok" ? null : copiesLabel(a.copies),
  ].filter(Boolean).join(", ");
}

/** "Fujifilm X-T5", once, where the model already says who made it. */
export function cameraText(d: PhotoAssetDetail["details"]): string | null {
  if (!d.model) return d.make ?? null;
  return d.make && !d.model.toLowerCase().startsWith(d.make.toLowerCase().split(" ")[0]!) ? `${d.make} ${d.model}` : d.model;
}

/** "f/2.8 · 1/250 s · ISO 200 · 35 mm" */
export function exposureText(d: PhotoAssetDetail["details"]): string | null {
  const parts = [d.fNumber ? `f/${d.fNumber}` : null, d.exposureTime ? `${d.exposureTime} s` : null, d.iso ? `ISO ${d.iso}` : null, d.focalLength ? `${Math.round(d.focalLength * 10) / 10} mm` : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function fileText(a: PhotoAsset): string {
  return [a.width && a.height ? `${a.width} × ${a.height}` : null, formatBytes(a.sizeBytes), a.mime.split("/")[1]?.toUpperCase().replace("QUICKTIME", "MOV"), lengthOf(a.durationMs) || null].filter(Boolean).join(" · ");
}

export function placeText(p: NonNullable<PhotoAssetDetail["details"]["place"]>): string {
  const country = p.country ? (new Intl.DisplayNames(["en"], { type: "region" }).of(p.country) ?? p.country) : null;
  return [p.city, p.state === p.city ? null : p.state, country].filter(Boolean).join(", ") || `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`;
}

/** "27.7172, 85.324" typed by a person; null for nothing; undefined for something else. */
export function readPlace(text: string): { lat: number; lon: number } | null | undefined {
  if (!text.trim()) return null;
  const m = /^\s*(-?\d+(?:\.\d+)?)°?\s*[,;\s]\s*(-?\d+(?:\.\d+)?)°?\s*$/.exec(text);
  if (!m) return undefined;
  const [lat, lon] = [Number(m[1]), Number(m[2])];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : undefined;
}

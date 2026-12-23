// Albums and shared links in words. No React.

import type { PhotoAlbum, SharedLink } from "@saas/contracts/photos";
import type { SharedLinkInput } from "@saas/sdk";
import { dayHere } from "./describe";
import { plural } from "./storage";

export const ALBUM_ROLE: Record<"viewer" | "editor", { value: "viewer" | "editor"; label: string; help: string }> = {
  viewer: { value: "viewer", label: "Can look", help: "Sees the photos in it, and can like and comment." },
  editor: { value: "editor", label: "Can add photos", help: "Also adds photos of their own and takes photos out." },
};

/** "May 2023", or "May 2023 to June 2024". */
export function spanOf(a: Pick<PhotoAlbum, "from" | "to">): string | null {
  if (!a.from || !a.to) return null;
  const month = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const [from, to] = [month(a.from), month(a.to)].sort((x, y) => Date.parse(`1 ${x}`) - Date.parse(`1 ${y}`)) as [string, string];
  return from === to ? from : `${from} to ${to}`;
}

/** Where a visitor goes. The key is after the #, which a browser sends to no server. */
export const linkAddress = (origin: string, key: string): string => `${origin}/share#${key}`;
export const keyFrom = (hash: string): string | null => /^#([A-Za-z0-9_-]{16,64})$/.exec(hash)?.[1] ?? null;

export interface LinkForm {
  description: string;
  /** Empty: none, or the one it has. */
  password: string;
  dropPassword: boolean;
  /** "never", "keep", a number of days, or "date" with `date`. */
  expires: "never" | "keep" | "1" | "7" | "30" | "date";
  date: string;
  showMetadata: boolean;
  allowDownload: boolean;
  allowUpload: boolean;
}

export const newLinkForm = (): LinkForm => ({ description: "", password: "", dropPassword: false, expires: "30", date: "", showMetadata: false, allowDownload: false, allowUpload: false });
export const formOfLink = (l: SharedLink): LinkForm => ({ description: l.description ?? "", password: "", dropPassword: false, expires: l.expiresAt ? "keep" : "never", date: "", showMetadata: l.showMetadata, allowDownload: l.allowDownload, allowUpload: l.allowUpload });

/** What to send, or what is wrong by field. */
export function linkInput(f: LinkForm, now = Date.now()): SharedLinkInput | { problems: { password?: string; date?: string } } {
  const problems: { password?: string; date?: string } = {};
  if (f.password && (f.password.length < 4 || f.password.length > 200)) problems.password = "Use 4 to 200 characters.";
  let expiresAt: string | null | undefined;
  if (f.expires === "never") expiresAt = null;
  else if (f.expires === "date") {
    // To the end of that day, where this person is.
    const at = /^\d{4}-\d\d-\d\d$/.test(f.date) ? new Date(`${f.date}T23:59:59`).getTime() : NaN;
    if (!(at > now)) problems.date = "Choose a day that is still to come.";
    else expiresAt = new Date(at).toISOString();
  } else if (f.expires !== "keep") expiresAt = new Date(now + Number(f.expires) * 86_400_000).toISOString();
  if (Object.keys(problems).length) return { problems };
  return {
    description: f.description.trim() || null,
    ...(f.password ? { password: f.password } : f.dropPassword ? { password: null } : {}),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    showMetadata: f.showMetadata,
    allowDownload: f.showMetadata && f.allowDownload,
    allowUpload: f.allowUpload,
  };
}

/** What a link allows, and until when, in one line. */
export function linkText(l: SharedLink): string {
  return [
    l.expired ? "Expired" : l.expiresAt ? `Until ${dayHere(l.expiresAt)}` : "No end date",
    l.hasPassword ? "password" : null,
    l.showMetadata ? "shows details" : null,
    l.allowDownload ? "downloads" : null,
    l.allowUpload ? "visitors can add photos" : null,
    l.uploads ? `${plural(l.uploads, "photo")} added by visitors` : null,
  ].filter(Boolean).join(" · ");
}

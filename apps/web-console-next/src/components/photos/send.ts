// Photos handed to the device's own share drawer. No React.

import type { PhotoAsset } from "@saas/contracts/photos";
import { formatBytes } from "./photos";
import { plural } from "./storage";

/** What browsers take at once, as Chrome has it; others take more. */
export const MOST_FILES = 10;
export const MOST_BYTES = 50_000_000;

interface Sharer {
  share?: (data: { files: File[] }) => Promise<void>;
  canShare?: (data: { files: File[] }) => boolean;
}
export const canTake = (files: File[], n: Sharer | undefined = typeof navigator === "undefined" ? undefined : (navigator as Sharer)): boolean => {
  try {
    return typeof n?.share === "function" && typeof n.canShare === "function" && n.canShare({ files });
  } catch {
    return false;
  }
};
/** The browser has a drawer that takes pictures. */
export const hasDrawer = (n?: Sharer): boolean => canTake([new File([new Uint8Array(1)], "photo.jpg", { type: "image/jpeg" })], ...(n ? [n] : []));

/** Why these are too much for the drawer, in words; null: they are not. */
export function tooMuch(photos: Pick<PhotoAsset, "sizeBytes" | "edit">[]): string | null {
  if (photos.length > MOST_FILES) return `This browser can hand over ${MOST_FILES} photos at a time, and these are ${photos.length}.`;
  const bytes = photos.reduce((n, a) => n + (a.edit?.sizeBytes ?? a.sizeBytes), 0);
  return bytes > MOST_BYTES ? `This browser can hand over ${formatBytes(MOST_BYTES)} at a time, and ${photos.length === 1 ? "this is" : "these are"} ${formatBytes(bytes)}.` : null;
}

/** Another ending, for a picture that is handed over in another format. */
export const named = (name: string, type: string): string => `${name.replace(/\.[^.]*$/, "")}.${type.split("/")[1] === "jpeg" ? "jpg" : (type.split("/")[1] ?? "jpg")}`;

export interface Got {
  file: File;
  /** The browser does not hand over the file as it is, so this is the picture made of it. */
  made: boolean;
}

/** One photo as a file the drawer takes: the original, or else the large picture made of it. Null: neither. */
export async function fileOf(read: (part: "original" | "preview") => Promise<{ blob: Blob; name: string }>, still: boolean, takes: (f: File[]) => boolean): Promise<Got | null> {
  const { blob, name } = await read("original");
  const file = new File([blob], name, { type: blob.type });
  if (takes([file])) return { file, made: false };
  if (!still) return null;
  const made = await read("preview");
  const other = new File([made.blob], named(name, made.blob.type), { type: made.blob.type });
  return takes([other]) ? { file: other, made: true } : null;
}

export const readyText = (got: Got[], missing: number): string | null => {
  const made = got.filter((g) => g.made).length;
  const parts = [
    ...(made ? [made === got.length ? `${made === 1 ? "It goes" : "They go"} as ${made === 1 ? "a picture" : "pictures"} in a common format.` : `${plural(made, "photo")} of these ${made === 1 ? "goes" : "go"} as a picture in a common format.`] : []),
    ...(missing ? [`${plural(missing, "file")} ${missing === 1 ? "is" : "are"} left out: this browser cannot hand ${missing === 1 ? "it" : "them"} over.`] : []),
  ];
  return parts.join(" ") || null;
};

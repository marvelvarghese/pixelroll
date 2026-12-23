import { extensionOf } from "@saas/media";

/** The month a photo is filed under on the user's storage: "2023/05". */
export function monthFolder(takenAt: number): string {
  const d = new Date(takenAt);
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The key a photo's original is written under: by month taken, named by its id. */
export function originalKey(assetId: string, takenAt: number, mime: string): string {
  return `${monthFolder(takenAt)}/${assetId}${extensionOf(mime)}`;
}

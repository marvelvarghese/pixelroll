/** File extensions by type; what is not here is not taken. */
export const EXT: Record<string, string> = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic", "image/heif": ".heif",
  "image/gif": ".gif", "image/avif": ".avif", "image/tiff": ".tif", "video/mp4": ".mp4", "video/quicktime": ".mov",
};

/** The key a photo's original is written under: by month taken, named by its id. */
export function originalKey(assetId: string, takenAt: number, mime: string): string {
  const d = new Date(takenAt);
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${assetId}${EXT[mime] ?? ""}`;
}

/** The key a photo's original is written under: by month taken, named by its id. */
export function originalKey(assetId: string, takenAt: number, extension: string): string {
  const d = new Date(takenAt);
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${assetId}${extension}`;
}

// Names of files on a person's storage, for what looks for photos there: camera
// folders (PXU-8) and imports (PXM-1).

/** What PixelRoll itself keeps on a connection: originals by their asset id, and what is made from them. */
export const OURS_RE = /(^|\/)(ast_[0-9A-HJKMNP-TV-Z]{26}|\.photos\/|\.pixelroll)/;

/** A folder's path as the file index has it, with its last slash; null when it is not one. */
export function folderName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const parts = v.normalize("NFC").split("/").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === "." || p === ".." || /[\u0000-\u001f\u007f]/.test(p))) return null;
  const path = `${parts.join("/")}/`;
  return path.length <= 512 && !OURS_RE.test(path) ? path : null;
}

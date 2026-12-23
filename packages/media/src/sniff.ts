import { ascii } from "./source.js";
import type { Container } from "./types.js";

// File types: what the bytes are, what a name says, and what PixelRoll takes.

/** Media type → the extension its file is stored with. */
const TYPES: Record<string, string> = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic", "image/heif": ".heif",
  "image/gif": ".gif", "image/avif": ".avif", "image/tiff": ".tif",
  "video/mp4": ".mp4", "video/quicktime": ".mov", "video/3gpp": ".3gp",
  "image/x-adobe-dng": ".dng", "image/x-canon-cr2": ".cr2", "image/x-canon-cr3": ".cr3", "image/x-nikon-nef": ".nef", "image/x-nikon-nrw": ".nrw",
  "image/x-sony-arw": ".arw", "image/x-fuji-raf": ".raf", "image/x-olympus-orf": ".orf", "image/x-panasonic-rw2": ".rw2",
  "image/x-pentax-pef": ".pef", "image/x-samsung-srw": ".srw",
};
const BY_EXTENSION = new Map([...Object.entries(TYPES).map(([t, e]) => [e.slice(1), t] as const), ["jpeg", "image/jpeg"], ["tiff", "image/tiff"], ["m4v", "video/mp4"], ["hif", "image/heif"]] as [string, string][]);
/** Other names the same types go by. */
const ALIAS: Record<string, string> = { "image/jpg": "image/jpeg", "image/dng": "image/x-adobe-dng", "video/x-m4v": "video/mp4", "image/heic-sequence": "image/heic", "image/heif-sequence": "image/heif" };
/** What a browser or phone says when it does not know, or knows only the container. */
const VAGUE = new Set(["", "application/octet-stream", "binary/octet-stream", "image/tiff", "image/*", "video/*"]);

export const isSupportedType = (type: string): boolean => type in TYPES;
export const isVideoType = (type: string): boolean => type.startsWith("video/");
export const isRawType = (type: string): boolean => /^image\/x-(adobe|canon|nikon|sony|fuji|olympus|panasonic|pentax|samsung)-/.test(type);
export const extensionOf = (type: string): string => TYPES[type] ?? "";

/** A file's media type, from what its sender said and, where that says too little, its name. Null when we do not take it. */
export function typeOf(declared: string, name?: string | null): string | null {
  const said = declared.split(";")[0]!.trim().toLowerCase();
  const type = ALIAS[said] ?? said;
  const byName = BY_EXTENSION.get(/\.([a-z0-9]{2,4})$/i.exec(name ?? "")?.[1]?.toLowerCase() ?? "");
  // Phones and browsers have many names for one RAW format; the extension has one.
  if (byName && (VAGUE.has(type) || (isRawType(byName) && !isSupportedType(type)))) return byName;
  return isSupportedType(type) ? type : null;
}

export function sniff(head: Uint8Array): Container | null {
  if (head.length < 12) return null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  const s = ascii(head);
  if (s.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (s.startsWith("RIFF") && s.slice(8, 12) === "WEBP") return "webp";
  if (s.startsWith("GIF8")) return "gif";
  if (s.startsWith("FUJIFILMCCD-RAW")) return "raf";
  if (/^(II[*\x55]\0|MM\0\*|IIR[OS]|MMOR)/.test(s)) return "tiff";
  const box = s.slice(4, 8);
  if (box === "ftyp") {
    const brand = s.slice(8, 12);
    if (brand === "crx ") return "cr3";
    if (/^avi[fs]$/.test(brand)) return "avif";
    if (/^(hei[cxms]|hev[cxms]|mif1|msf1)$/.test(brand)) return s.slice(16).includes("avif") ? "avif" : "heif";
    return brand === "qt  " ? "quicktime" : "mp4";
  }
  // QuickTime files from before `ftyp`.
  return /^(moov|mdat|wide|free|skip|pnot)$/.test(box) ? "quicktime" : null;
}

// Encrypted libraries in the browser (PXC-13). The cryptography is the SDK's
// (photo-encryption.ts); this is what a page adds to it: which libraries this
// browser knows as encrypted, whether a photo may go into one now, and reading
// a photo's files with a key that is open. No React.
//
// Keys are in the page's memory and nowhere else: closing the tab forgets them.
// What stays in the browser is each library's `keyId`, which opens nothing. By
// it a server that says a library is not encrypted any more, or gives out
// another key for it, is not believed without its owner.

import { readMetadata, type MediaMetadata } from "@saas/media";
import { browserStills, decryptFile, encryptedSize, PhotoEncryptionError, readEncryptedHeader, type EncryptedUploadMeta, type LibraryKey, type PhotoPart } from "@saas/sdk";
import type { PhotosLibrary } from "@saas/contracts/photos";

/** Whether new encrypted libraries can be made here. The server says so; an answer without it means no. */
export const offersEncryption = (tenant: object | null): boolean => (tenant as { encryptedLibraries?: unknown } | null)?.encryptedLibraries === true;

const mark = (libraryId: string) => `pixelroll.encrypted.${libraryId}`;

/** The key this browser knows a library by; null: it has never seen it encrypted. */
export function knownKey(libraryId: string): string | null {
  try {
    return localStorage.getItem(mark(libraryId));
  } catch {
    return null;
  }
}
/** With null, its owner said that it is not encrypted any more. */
export function rememberKey(libraryId: string, keyId: string | null): void {
  try {
    if (keyId) localStorage.setItem(mark(libraryId), keyId);
    else localStorage.removeItem(mark(libraryId));
  } catch {
    /* a browser that keeps nothing: the server's word is all there is */
  }
}

export type Gate =
  | { at: "plain" }
  | { at: "open"; key: LibraryKey }
  | { at: "locked" }
  /** It was encrypted when this browser last saw it, and the server says that it is not. */
  | { at: "withdrawn" }
  /** The server names another key than the one this browser knows. */
  | { at: "changed" };

export function gateOf(library: Pick<PhotosLibrary, "encryption">, known: string | null, key: LibraryKey | null): Gate {
  const said = library.encryption?.keyId ?? null;
  if (!said) return known ? { at: "withdrawn" } : { at: "plain" };
  if (known && known !== said) return { at: "changed" };
  return key?.keyId === said ? { at: "open", key } : { at: "locked" };
}

/** Its key is not open here. */
export class LockedError extends Error {
  readonly code = "library_locked";
}

const HEAD = 40;
/**
 * A photo's file as it came, decrypted if it is encrypted. `fileId`, where the
 * photo is known to be encrypted: another photo's file is then refused, and so is
 * one that is not encrypted at all.
 */
export async function openFile(sealed: Blob, part: PhotoPart, keyOf: (keyId: string) => LibraryKey | null, fileId?: string, type = "image/webp"): Promise<Blob> {
  const head = readEncryptedHeader(new Uint8Array(await sealed.slice(0, HEAD).arrayBuffer()));
  if (!head) {
    if (fileId) throw new PhotoEncryptionError("damaged", "This file is not encrypted, and should be");
    return sealed;
  }
  const key = keyOf(head.keyId);
  if (!key) throw new LockedError("locked");
  return new Blob([await decryptFile(key, sealed, { part, ...(fileId ? { fileId } : {}) })], { type });
}

/** What a file's name and its own words say it is, for showing it: a picture or a video, or nothing a browser would run. */
export const safeType = (mime: string | undefined): string => (mime && /^(image\/(?!svg)|video\/)[\w.+-]+$/.test(mime) ? mime : "application/octet-stream");

/** The most the API takes in one request, and an encrypted photo goes in one. */
const MOST = 95 * 1024 * 1024;
export const tooLargeToEncrypt = (size: number): boolean => encryptedSize(size) > MOST;

/** What of a photo is worth knowing later, read here because the server cannot. */
function detailsOf(m: MediaMetadata): Record<string, unknown> {
  const { make, model, lensModel, fNumber, exposureTime, iso, focalLength, gps, title, dateTimeOriginal, offsetTimeOriginal } = m;
  const all = { make, model, lensModel, fNumber, exposureTime, iso, focalLength, gps, title: title?.slice(0, 500), description: m.description?.slice(0, 2000), localTime: dateTimeOriginal, timeZone: offsetTimeOriginal };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
}

/** Everything that goes along with a photo: its name and camera encrypted, its date and size in pixels for the timeline. */
export async function aboutFile(file: File, stillsOf: typeof browserStills = browserStills): Promise<EncryptedUploadMeta> {
  const m = await readMetadata({ size: file.size, read: async (at, n) => new Uint8Array(await file.slice(at, at + n).arrayBuffer()) }, file.type).catch(() => null);
  const kind = m?.kind ?? (file.type.startsWith("video/") ? "video" : "image");
  const made = kind === "video" ? null : await stillsOf(file).catch(() => null);
  const [width, height] = [made?.width ?? m?.width, made?.height ?? m?.height];
  return {
    filename: file.name,
    takenAt: new Date(m?.takenAt ?? file.lastModified).toISOString(),
    kind,
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(m?.durationMs ? { durationMs: Math.round(m.durationMs) } : {}),
    ...(m ? { details: detailsOf(m) } : {}),
    ...(made ? { stills: made.stills } : {}),
  };
}

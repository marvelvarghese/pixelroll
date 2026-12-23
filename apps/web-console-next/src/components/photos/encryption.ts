// Encrypted libraries in the browser (PXC-13). The cryptography is the SDK's
// (photo-encryption.ts); this is what a page adds to it: which libraries this
// browser knows as encrypted, whether a photo may go into one now, and reading
// a photo's files with a key that is open. No React.
//
// Keys are in the page's memory and nowhere else: closing the tab forgets them.
// What stays in the browser is each library's `keyId`, which opens nothing, and a
// mark of the name of those the person said are not encrypted. By the first a server that says a library is not encrypted any more, or gives out
// another key for it, is not believed without its owner.

import { readMetadata, type MediaMetadata } from "@saas/media";
import { browserStills, decryptFile, encryptedSize, PhotoEncryptionError, readEncryptedHeader, type EncryptedUploadMeta, type LibraryKey, type PhotoPart } from "@saas/sdk";
import type { PhotoAsset, PhotosLibrary, PhotosSetup } from "@saas/contracts/photos";

/** Whether new encrypted libraries can be made here. The server says so; an answer without it means no. */
export const offersEncryption = (setup: Pick<PhotosSetup, "encryptedLibraries"> | null): boolean => setup?.encryptedLibraries === true;

// Kept in the page as well: a browser that keeps nothing, or whose storage was
// cleared meanwhile, does not make an encrypted library look like another.
const page = new Map<string, string>();
const [ENCRYPTED, PLAIN] = ["pixelroll.encrypted.", "pixelroll.plain."];
const kept = (name: string): string | null => {
  try {
    const there = localStorage.getItem(name);
    // Read once, it stays known here even if the browser is made to forget it.
    if (there) page.set(name, there);
  } catch {
    /* the page's own is what there is */
  }
  return page.get(name) ?? null;
};
function keep(name: string, value: string | null): void {
  if (value) page.set(name, value);
  else page.delete(name);
  try {
    if (value) localStorage.setItem(name, value);
    else localStorage.removeItem(name);
  } catch {
    /* only for as long as the page is open, then */
  }
}

/** The key this browser knows a library by; null: it has never seen it encrypted. */
export const knownKey = (libraryId: string): string | null => kept(ENCRYPTED + libraryId);
/** With null, its owner said that it is not encrypted any more. */
export const rememberKey = (libraryId: string, keyId: string | null): void => keep(ENCRYPTED + libraryId, keyId);

/** Takes every mark into the page. */
export function readMarks(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(ENCRYPTED)) kept(k);
  } catch {
    /* none, then */
  }
}
function knowsEncrypted(): boolean {
  readMarks();
  return [...page.keys()].some((k) => k.startsWith(ENCRYPTED));
}
/** Enough to tell one name from another, without leaving names in the browser for its next user. */
function nameMark(name: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (const c of name) {
    a = Math.imul(a ^ c.codePointAt(0)!, 2654435761);
    b = Math.imul(b ^ c.codePointAt(0)!, 1597334677);
  }
  return `n${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}
/** A library that is encrypted and one that is not are never to go by one name: nobody could tell which they add to. */
export const sameNameEncrypted = (all: PhotosLibrary[] | undefined, name: string, self: { id?: string; encryption: unknown }): boolean =>
  (all ?? []).some((l) => l.id !== self.id && l.name.trim().toLowerCase() === name.trim().toLowerCase() && Boolean(l.encryption || self.encryption));
export const SAME_NAME = "Another library has that name, and one of the two is encrypted. Choose another, so that you can tell them apart.";

/**
 * The server chooses libraries' ids and says their names, so it could show an
 * encrypted one as another that is not. Whoever has used an encrypted library here
 * is therefore asked once for each library that is not, and again when it goes by
 * another name, before anything goes there.
 */
export const plainUnsaid = (libraryId: string, name: string): boolean => knowsEncrypted() && kept(PLAIN + libraryId) !== nameMark(name);
/** The person knows that the library they see by this name is not encrypted. */
export const sayPlain = (libraryId: string, name: string): void => keep(PLAIN + libraryId, nameMark(name));

/** In a library this browser knows as encrypted, a photo that is not: the server can see it, and could have put it there. `lookingAt`: the library it is shown as part of, whatever it says itself. */
export const isBare = (a: Pick<PhotoAsset, "libraryId" | "encrypted">, lookingAt: string | null = null): boolean => !a.encrypted && [a.libraryId, lookingAt].some((id) => id !== null && knownKey(id) !== null);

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
  // A key that is open here is proof enough, whatever the browser remembers.
  if (!said) return known || key ? { at: "withdrawn" } : { at: "plain" };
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

/** What a file's name and its own words say it is, for showing it: a picture or a video, or nothing a browser would run (a type that ends in +xml can carry a script). */
export const safeType = (mime: string | undefined): string => (mime && /^(image\/(?!svg)|video\/)[\w.-]+$/i.test(mime) ? mime : "application/octet-stream");

/** A picture of a kind that cannot carry a script. Everything shown is made one of these, whatever the server calls it. */
export const asPicture = (b: Blob): Blob => (/^image\/(jpeg|png|webp|gif|avif|bmp)$/.test(b.type) ? b : new Blob([b], { type: "application/octet-stream" }));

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

import type { StoredObject } from "./types.js";

// Uploads that outlive the call that started them (large-uploads design §1). An
// `UploadSession` is held by one invocation and ends with it; an `OpenUpload` is
// plain JSON that can be stored, and taken up by any later call, or by a person's
// own browser, which sends the bytes straight to the provider.
//
// What the provider says it holds is what counts, here and in every caller:
// nobody's own list of what was sent is trusted.

/** An upload in progress. Whoever has it can write the file: store it, never log or return it. */
export interface OpenUpload {
  /** The key the file gets, as for `put`. */
  key: string;
  sizeBytes: number;
  contentType: string;
  /** Every part holds exactly this many bytes, but the last. */
  partBytes: number;
  /** The provider's own handle on it. */
  ref: Record<string, string>;
  /** As it was opened with. */
  exclusive?: boolean;
}

export interface OpenOptions {
  sizeBytes: number;
  contentType: string;
  /** The web page whose browser will send the bytes; some providers open a session for one origin only. */
  origin?: string;
  /**
   * The name is a person's choice and not ours alone, so someone else may put a
   * file there meanwhile. Nothing is written over where the provider can be told
   * so, and `cancel` leaves a finished file alone: it may be theirs.
   */
  exclusive?: boolean;
}

export interface Sums {
  sha1: string;
  /** In the provider's own kind of checksum; null where it has none that says what is in a file. */
  own: string | null;
}

export interface Held {
  /** Bytes the provider holds from the start, without a gap. */
  bytes: number;
  /** For a provider that takes parts in any order: the numbers (from 1) of the whole ones it holds. */
  parts: number[] | null;
}

/** Where a client sends bytes by itself. Each address is a secret that writes this one file and nothing else. */
export type DirectLinks =
  /** One address for each part, in any order. */
  | { kind: "parts"; parts: { n: number; url: string }[]; expiresAt: number }
  /** One address for the whole file, in order, `sendBytes` at a time, each with a Content-Range. */
  | { kind: "session"; url: string; sendBytes: number };

export interface ResumableUploads {
  /** The largest file this can write. */
  readonly maxBytes: number;
  /** The file is there with its last part, before `finish`. */
  readonly publishesWhole?: boolean;
  open(key: string, opts: OpenOptions): Promise<OpenUpload>;
  /**
   * Writes the part at `offset`, a multiple of `partBytes`. Sending the same
   * part again is no error, because the answer to the first may have been lost.
   * Returns the upload as it now is.
   */
  append(u: OpenUpload, offset: number, part: Uint8Array): Promise<OpenUpload>;
  /** What the provider holds: all of it, when the file is there already. Null when it no longer knows the upload, and another has to be opened. */
  held(u: OpenUpload): Promise<Held | null>;
  /** Publishes the file. Safe to ask twice. `sums`: of the whole file, where the caller has worked them out from every byte. */
  finish(u: OpenUpload, sums?: Sums): Promise<StoredObject>;
  /** Drops what was sent, the finished file included unless it is `exclusive`. Safe to ask twice. */
  cancel(u: OpenUpload): Promise<void>;
  /** For a provider that lets a client send bytes without our credential. `parts` are numbers from 1. */
  links?(u: OpenUpload, parts: number[]): Promise<DirectLinks>;
}

/** How long an address for one part works: long enough for a slow line, short enough to be worthless later. */
export const LINK_SECONDS = 60 * 60;

export const partCount = (u: Pick<OpenUpload, "sizeBytes" | "partBytes">): number => Math.max(1, Math.ceil(u.sizeBytes / u.partBytes));
/** How many bytes part `n` (from 1) holds. */
export const partSize = (u: Pick<OpenUpload, "sizeBytes" | "partBytes">, n: number): number => Math.min(u.partBytes, u.sizeBytes - (n - 1) * u.partBytes);

/** Bytes held from the start, from the numbers of the parts that are there. */
export function heldFrom(u: OpenUpload, parts: Iterable<number>): Held {
  const have = new Set(parts);
  let n = 1;
  while (have.has(n) && n <= partCount(u)) n++;
  return { bytes: Math.min(u.sizeBytes, (n - 1) * u.partBytes), parts: [...have].sort((a, b) => a - b) };
}

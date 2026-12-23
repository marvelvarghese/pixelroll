import { hasherFor } from "./hash.js";
import type { StorageAdapter, StoredObject } from "./types.js";

// Is a copy still there, and still the photo (placement design; PXP-6, PXP-8)?
// Asked of the provider now, never of an index. A provider's checksum that has
// not changed since the copy was proven says yes; one that has changed proves
// nothing by itself (a bucket that was encrypted again gives every file a new
// ETag), so then the bytes decide.

export interface RecordedCopy {
  path: string;
  /** What the provider said when the copy was proven. */
  providerChecksum: string | null;
  sizeBytes: number;
  /** Of the bytes that were uploaded; null for files PixelRoll made. */
  sha256: string | null;
}

export type CopyVerdict =
  | { state: "ok"; read: boolean; now: StoredObject }
  | { state: "missing" }
  | { state: "damaged"; reason: "size" | "checksum" | "bytes" };

/** Reads a file to its end; null when it is not there. */
export async function digestOf(a: StorageAdapter, path: string): Promise<{ sha256: string; sizeBytes: number } | null> {
  const res = await a.get(path);
  if (!res) return null;
  const h = hasherFor("sha256");
  let sizeBytes = 0;
  const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader();
  for (;;) {
    const part = await reader?.read();
    if (!part || part.done) break;
    h.update(part.value);
    sizeBytes += part.value.byteLength;
  }
  return { sha256: h.digest(), sizeBytes };
}

/**
 * With `read`, the bytes are read whatever the provider says of them. Bytes that
 * are wrong are read once more: a photo is not given up for one bad answer. Throws
 * when the provider does not answer.
 */
export async function verifyCopy(a: StorageAdapter, copy: RecordedCopy, opts: { read: boolean }): Promise<CopyVerdict> {
  const now = await a.head(copy.path);
  if (!now) return { state: "missing" };
  if (now.sizeBytes !== copy.sizeBytes && (now.sizeBytes || copy.sizeBytes)) return { state: "damaged", reason: "size" };
  const told = now.providerChecksum !== null && copy.providerChecksum !== null;
  const same = told && now.providerChecksum === copy.providerChecksum;
  if (copy.sha256 === null) return told && !same ? { state: "damaged", reason: "checksum" } : { state: "ok", read: false, now };
  if (same && !opts.read) return { state: "ok", read: false, now };
  let held = await digestOf(a, copy.path);
  if (held && held.sha256 !== copy.sha256) held = await digestOf(a, copy.path);
  if (!held) return { state: "missing" };
  return held.sha256 === copy.sha256 ? { state: "ok", read: true, now } : { state: "damaged", reason: "bytes" };
}

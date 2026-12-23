// How one file gets into a library: whole when it is small, and through
// packages/upload-client in pieces when it is not. No React.

import type { PixelRoll } from "@saas/sdk";
import type { LibraryKey } from "@saas/sdk";
import type { PhotoAsset } from "@saas/contracts/photos";
import { fileSource, uploadFile } from "@saas/upload-client";
import { aboutFile, knownKey, LockedError, openFile, plainUnsaid, tooLargeToEncrypt } from "./encryption";
import { CANCELLED, type Send } from "./upload-queue";

/** Over this a file goes in pieces, so that a bad line costs a piece and not all of it. */
export const WHOLE = 32 * 1024 * 1024;
/** The most the API takes in one request. */
export const MOST_WHOLE = 95 * 1024 * 1024;

type Report = { bytes: number } | { sum: string } | { failed: true };

/** The file's checksum, reckoned beside the page. Undefined where that does not work: the client then does it itself. */
function checksumBeside(file: File, signal: AbortSignal, onBytes: (n: number) => void): Promise<string | undefined> {
  return new Promise((done, stop) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./checksum.worker.ts", import.meta.url), { type: "module" });
    } catch {
      return done(undefined);
    }
    const aborted = () => (worker.terminate(), stop(signal.reason));
    const end = (sum: string | undefined) => {
      signal.removeEventListener("abort", aborted);
      worker.terminate();
      done(sum);
    };
    if (signal.aborted) return aborted();
    signal.addEventListener("abort", aborted, { once: true });
    worker.onmessage = (e: MessageEvent<Report>) => ("bytes" in e.data ? onBytes(e.data.bytes) : end("sum" in e.data ? e.data.sum : undefined));
    worker.onerror = () => end(undefined);
    worker.postMessage(file);
  });
}

const refusal = (code: string) => Object.assign(new Error(code), { code });

/** Is this photo that file? The server says so, and its thumbnail would be made for whichever photo it names. */
async function isSame(client: Pick<PixelRoll, "photos">, orgId: string, key: LibraryKey, asset: PhotoAsset, file: Blob, signal: AbortSignal): Promise<boolean> {
  if (asset.encrypted?.keyId !== key.keyId) return false;
  try {
    const there = await openFile(await client.photos.file(orgId, asset.id, "original", { signal }), "original", (id) => (id === key.keyId ? key : null), asset.encrypted.fileId);
    if (there.size !== file.size) return false;
    const [a, b] = (await Promise.all([there.arrayBuffer(), file.arrayBuffer()])).map((x) => new Uint8Array(x));
    return a!.every((x, i) => x === b![i]);
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

export const sendWith = (client: Pick<PixelRoll, "photos" | "photoLibrary" | "photoUploads">, keyOf: (libraryId: string) => LibraryKey | null = () => null, { checksum = checksumBeside, known = knownKey, unsaid = plainUnsaid, describe = aboutFile } = {}): Send => async (file, target, { signal, onProgress }) => {
  const { orgId, libraryId } = target;
  if (target.keyId) {
    const key = keyOf(libraryId);
    if (key?.keyId !== target.keyId) throw new LockedError("locked");
    if (tooLargeToEncrypt(file.size)) throw refusal("encrypted_too_large");
    onProgress({ phase: "reading", bytes: 0, uploadId: null });
    const about = await describe(file);
    signal.throwIfAborted();
    onProgress({ phase: "sending", bytes: 0, uploadId: null });
    const { stills = [], ...rest } = about;
    const sent = await client.photos.uploadEncrypted(orgId, libraryId, key, file, rest, { signal });
    // One that was cut off here the last time has none yet, and nobody else can make them.
    if (sent.duplicate && (sent.asset.trashedAt || sent.asset.thumbnail === "ready" || !stills.length || !(await isSame(client, orgId, key, sent.asset, file, signal)))) return sent;
    try {
      for (const still of stills) await client.photos.uploadEncryptedStill(orgId, key, sent.asset, still, { signal });
    } catch (e) {
      // Given up after it had arrived: it does not stay among the photos.
      if (signal.aborted && signal.reason === CANCELLED && !sent.duplicate) await client.photoLibrary.trash(orgId, [sent.asset.id]).catch(() => undefined);
      throw e;
    }
    return sent;
  }
  // Whatever the server says: this browser saw the library encrypted, and its owner has not said otherwise.
  if (known(libraryId) || keyOf(libraryId)) throw refusal("encryption_doubtful");
  if (unsaid(libraryId, target.libraryName ?? "")) throw refusal("plain_unsaid");
  const whole = () => client.photos.upload(orgId, libraryId, file, { filename: file.name, takenAt: new Date(file.lastModified).toISOString() }, { signal });
  if (file.size <= WHOLE) return whole();

  let uploadId: string | null = null;
  try {
    const sum = await checksum(file, signal, (bytes) => onProgress({ phase: "reading", bytes, uploadId: null }));
    return await uploadFile(client.photoUploads, fileSource(file), {
      orgId,
      libraryId,
      signal,
      ...(sum ? { checksum: sum } : {}),
      onProgress: (p) => {
        uploadId = p.uploadId;
        onProgress({ phase: p.phase, bytes: p.bytes, uploadId });
      },
    });
  } catch (e) {
    // This storage takes no file in pieces, but perhaps this one in one.
    if ((e as { code?: string }).code === "large_upload_unsupported" && file.size <= MOST_WHOLE) return whole();
    // Given up, not only stopped: nothing of it is to stay on the storage.
    if (signal.aborted && signal.reason === CANCELLED && uploadId) await client.photoUploads.cancel(orgId, uploadId).catch(() => undefined);
    throw e;
  }
};

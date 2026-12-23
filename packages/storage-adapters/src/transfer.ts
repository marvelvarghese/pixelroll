import { hasherFor, provesContent } from "./hash.js";
import { writeStream } from "./stream.js";
import { AdapterError, type StorageAdapter, type StoredObject } from "./types.js";

// Copying a file between any two providers so that the copy is known to be good
// (storage-hub design §2: verify before delete; PXH-12). Nothing is overwritten,
// and a source is only ever removed by `removeSource`, with proof of a copy.

export type TransferProblem =
  /** The source is not there any more. */
  | "source_gone"
  /** What was read is not what its provider says it holds. */
  | "source_damaged"
  /** It was changed after it was copied, so it is not removed. */
  | "source_changed"
  /** Another file has that name at the destination. */
  | "name_taken"
  /** The destination holds other bytes than were sent. */
  | "copy_damaged";

export class TransferError extends Error {
  constructor(
    readonly code: TransferProblem,
    message: string,
  ) {
    super(message);
    this.name = "TransferError";
  }
}

export interface Copied {
  /** The source as it was when it was read. */
  source: StoredObject;
  stored: StoredObject;
  sha256: string;
  /** The destination's own checksum proves the copy, or it was read back. */
  verifiedBy: "provider" | "reading";
  /** The same bytes were there before. */
  already: boolean;
}

export interface CopyOptions {
  /**
   * What to do when the same bytes are at the destination already. `keep` calls
   * that a copy. `refuse` does not: before a move, the "copy" may be the source
   * itself, reached through another connection.
   */
  same: "keep" | "refuse";
  /** Called once the name is known to be free, before anything is written. */
  begin?: () => Promise<void>;
  /** The SHA-1 the file is known to have had. A source that no longer has it is damaged, whatever its provider says. */
  sha1?: string;
}

/**
 * Deletes a file we wrote, if what is there is still that file. The name is a
 * person's choice, so by now it can be another's. False when it was left alone,
 * because it is another file or nothing says which it is.
 */
export async function removeOurs(a: StorageAdapter, ours: StoredObject): Promise<boolean> {
  try {
    const now = await a.head(ours.path);
    if (!now) return true;
    if (!isOurs(now, ours)) return false;
    await a.delete(ours.path);
    return true;
  } catch {
    return false;
  }
}

/** Is what is there now certainly the file we wrote? Without a checksum nothing says so: another file can have the same size. */
export const isOurs = (now: StoredObject, ours: StoredObject): boolean => now.providerChecksum !== null && now.providerChecksum === ours.providerChecksum && now.sizeBytes === ours.sizeBytes;

/** Said when a copy that came to nothing could not be taken away again. */
export const LEFT_THERE = "the file at the destination was left there, because it may not be ours";
export const left = (err: TransferError): TransferError => new TransferError(err.code, `${err.message}; ${LEFT_THERE}`);

const empty = () => new ReadableStream<Uint8Array>({ start: (c) => c.close() });

async function open(a: StorageAdapter, path: string): Promise<{ body: ReadableStream<Uint8Array>; type: string } | null> {
  const res = await a.get(path);
  return res && { body: (res.body as ReadableStream<Uint8Array> | null) ?? empty(), type: res.headers.get("content-type") ?? "application/octet-stream" };
}

/** Reads a file to its end; its size and the hashes asked for. */
export async function readHashes(a: StorageAdapter, path: string, kinds: StoredObject["checksumKind"][]): Promise<{ size: number; of: string[] } | null> {
  const file = await open(a, path);
  if (!file) return null;
  const hashers = kinds.map((k) => hasherFor(k));
  let size = 0;
  const reader = file.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    for (const h of hashers) h.update(value);
  }
  return { size, of: hashers.map((h) => h.digest()) };
}

const gone = () => new TransferError("source_gone", "the file is no longer there");
const damaged = () => new TransferError("source_damaged", "the file read is not the one its provider describes");

/** Copies the file at `path` to `key` on another connection, and proves the copy. */
export async function copyFile(from: StorageAdapter, path: string, to: StorageAdapter, key: string, opts: CopyOptions): Promise<Copied> {
  const source = await from.head(path);
  if (!source) throw gone();

  const there = await to.find(key);
  if (there) {
    const taken = new TransferError("name_taken", "another file has that name there");
    if (opts.same === "refuse" || there.sizeBytes !== source.sizeBytes) throw taken;
    const read = await readHashes(from, path, [source.checksumKind, there.checksumKind, "sha256", "sha1"]);
    if (!read) throw gone();
    if (provesContent(source, { providerHash: read.of[0]! }) === false || (opts.sha1 && opts.sha1 !== read.of[3])) throw damaged();
    const proven = provesContent(there, { providerHash: read.of[1]! });
    if (proven === false) throw taken;
    if (proven === null && (await readHashes(to, there.path, ["sha256"]))?.of[0] !== read.of[2]) throw taken;
    return { source, stored: there, sha256: read.of[2]!, verifiedBy: proven ? "provider" : "reading", already: true };
  }

  await opts.begin?.();
  const file = await open(from, path);
  if (!file) throw gone();
  const own = hasherFor(source.checksumKind);
  const sha1 = opts.sha1 ? hasherFor("sha1") : null;
  const watched = file.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        own.update(chunk);
        sha1?.update(chunk);
        out.enqueue(chunk);
      },
    }),
  );
  const { stored, sha256, proven } = await writeStream(to, key, watched, { sizeBytes: source.sizeBytes, contentType: file.type, exclusive: true }).catch((err: unknown) => {
    throw err instanceof AdapterError && err.code === "conflict" ? new TransferError("name_taken", "another file has that name there") : err;
  });
  // A copy that is not good is taken away again.
  const undo = async (err: TransferError): Promise<never> => {
    throw (await removeOurs(to, stored)) ? err : left(err);
  };
  if (provesContent(source, { providerHash: own.digest() }) === false || (sha1 && sha1.digest() !== opts.sha1)) return undo(damaged());
  if (proven === false || (proven === null && (await readHashes(to, stored.path, ["sha256"]))?.of[0] !== sha256)) return undo(new TransferError("copy_damaged", "the copy does not hold the bytes that were sent"));
  return { source, stored, sha256, verifiedBy: proven ? "provider" : "reading", already: false };
}

/** Removes a file that was copied, unless it has been changed since. */
export async function removeSource(from: StorageAdapter, path: string, copied: StoredObject): Promise<void> {
  const now = await from.head(path);
  if (!now) return;
  const sum = (o: StoredObject) => o.providerChecksum ?? `at ${o.modifiedAt ?? "?"}`;
  if (now.sizeBytes !== copied.sizeBytes || sum(now) !== sum(copied)) throw new TransferError("source_changed", "the file was changed after it was copied, so it was not removed");
  await from.delete(path);
}

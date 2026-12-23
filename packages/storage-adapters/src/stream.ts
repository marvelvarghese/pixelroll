import { hasherFor, provesContent } from "./hash.js";
import { AdapterError, nameTaken, type StorageAdapter, type StoredObject, type UploadOptions, type UploadSession } from "./types.js";

// Writing a stream to any adapter with a bounded amount of memory: small files
// in one put, larger ones through the provider's upload session, hashed on the
// way so the copy can be checked against what the provider reports.

/** Up to this size a file is held in memory and sent in one request. */
export const SINGLE_PUT_BYTES = 8 * 1024 * 1024;

export interface StreamWrite {
  stored: StoredObject;
  /** SHA-256 of the bytes that went through. */
  sha256: string;
  /**
   * true: the provider's report proves it holds these bytes. false: it proves
   * it holds others. null: it cannot tell; read the copy back to know.
   */
  proven: boolean | null;
}

/** Re-cuts a stream into parts of exactly `size` bytes; the last holds the rest. */
export async function* partsOf(body: ReadableStream<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let part = new Uint8Array(size);
  let filled = 0;
  let ended = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let at = 0;
      while (at < value.byteLength) {
        const n = Math.min(size - filled, value.byteLength - at);
        part.set(value.subarray(at, at + n), filled);
        filled += n;
        at += n;
        if (filled === size) {
          yield part;
          part = new Uint8Array(size);
          filled = 0;
        }
      }
    }
    ended = true;
    if (filled) yield part.subarray(0, filled);
  } finally {
    // The consumer stopped early: let the source go.
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * Writes `body`, which must hold exactly `sizeBytes`. A stream that is shorter
 * or longer leaves no file behind.
 */
export async function writeStream(adapter: StorageAdapter, key: string, body: ReadableStream<Uint8Array>, opts: UploadOptions): Promise<StreamWrite> {
  const { checksumKind } = adapter.capabilities;
  const own = hasherFor(checksumKind);
  const sha = hasherFor("sha256");
  let seen = 0;
  const count = (part: Uint8Array) => {
    seen += part.byteLength;
    if (seen > opts.sizeBytes) throw wrongSize(adapter, opts.sizeBytes, seen);
    own.update(part);
    sha.update(part);
  };

  // As late as it can be: from here on a file of that name would be written over, where the storage does not mind the name itself.
  const lookAgain = async () => {
    if (opts.exclusive && (await adapter.find(key))) throw nameTaken(adapter.provider);
  };

  let stored: StoredObject;
  if (opts.sizeBytes <= SINGLE_PUT_BYTES || !adapter.startUpload) {
    // One byte over, so a longer stream is noticed rather than cut.
    const chunks: Uint8Array[] = [];
    for await (const part of partsOf(body, Math.min(SINGLE_PUT_BYTES, opts.sizeBytes + 1))) {
      count(part);
      chunks.push(part);
    }
    if (seen !== opts.sizeBytes) throw wrongSize(adapter, opts.sizeBytes, seen);
    await lookAgain();
    stored = await adapter.put(key, join(chunks, seen), opts.contentType, opts.exclusive ? { exclusive: true } : {});
  } else {
    const session: UploadSession = await adapter.startUpload(key, opts);
    try {
      for await (const part of partsOf(body, session.partBytes)) {
        count(part);
        // A session may publish the file with its last part, so a short stream must stop before it.
        if (part.byteLength < session.partBytes && seen !== opts.sizeBytes) throw wrongSize(adapter, opts.sizeBytes, seen);
        if (seen === opts.sizeBytes && adapter.resumable?.publishesWhole) await lookAgain();
        await session.write(part);
      }
      if (seen !== opts.sizeBytes) throw wrongSize(adapter, opts.sizeBytes, seen);
      if (!adapter.resumable?.publishesWhole) await lookAgain();
      stored = await session.complete();
    } catch (err) {
      await session.abort().catch(() => undefined);
      throw err;
    }
  }
  const proven = stored.verified ? true : provesContent(stored, { providerHash: own.digest() });
  return { stored, sha256: sha.digest(), proven };
}

function wrongSize(adapter: StorageAdapter, want: number, got: number): AdapterError {
  return new AdapterError(adapter.provider, 400, `the source holds ${got > want ? `over ${want}` : got} bytes, not ${want}`, { code: "invalid" });
}

function join(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

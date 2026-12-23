import { rangedSource, type ByteSource } from "@saas/media";
import type { Env } from "./env.js";
import { readFirst } from "./storage-client.js";

// A photo's original, wherever its copies are: read in ranges for what it says
// about itself, or as a stream for what is made from it.

export interface Original {
  readonly size: number;
  readonly type: string;
  /** For the metadata readers: small reads, kept and bounded. */
  readonly source: ByteSource;
  bytes(offset: number, length: number): Promise<Uint8Array>;
  stream(): Promise<ReadableStream<Uint8Array>>;
}

export function storedOriginal(env: Env, tenantId: string, replicas: { connectionId: string; path: string }[], size: number, type: string, requestId: string): Original {
  const hub = env.STORAGE_HUB_WORKER;
  if (!hub) throw new Error("storage-hub is not bound");
  // The pipeline can wait: a person looking at photos goes first.
  const get = (range?: { offset: number; length: number }) => readFirst(hub, tenantId, replicas, requestId, "background", range);
  const bytes = async (offset: number, length: number) => new Uint8Array(await (await get({ offset, length })).arrayBuffer());
  return {
    size,
    type,
    source: rangedSource(size, bytes),
    bytes,
    async stream() {
      const { body } = await get();
      if (!body) throw new Error("the original came back empty");
      return body;
    },
  };
}

export function heldOriginal(file: Uint8Array, type: string): Original {
  const bytes = async (offset: number, length: number) => file.subarray(offset, offset + length);
  return { size: file.byteLength, type, source: { size: file.byteLength, read: bytes }, bytes, stream: async () => new Blob([new Uint8Array(file)]).stream() };
}

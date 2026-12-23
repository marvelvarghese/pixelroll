import { createHash } from "node:crypto";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import type { StorageAdapter } from "@saas/storage-adapters";
import { digest } from "@storage-hub-worker/import-source";

// A file too large for one call is read in several, and comes to the same hashes.

const body = sampleBytes(1_000_003, 7);
const file = { body, checksum: "etag-1" };
const adapter = { provider: "s3", get: async (_p: string, o?: { range?: { offset: number; length: number } }) => new Response(o?.range ? file.body.slice(o.range.offset, o.range.offset + o.range.length) : file.body), head: async (path: string) => ({ path, providerChecksum: file.checksum, checksumKind: "etag", sizeBytes: file.body.byteLength, modifiedAt: 1 }) } as unknown as StorageAdapter;
const most = { oneCall: 1000, aCall: 300_000 };
const hex = (a: string) => createHash(a).update(body).digest("hex");

afterEach(() => void Object.assign(file, { body, checksum: "etag-1" }));

it("goes on where the last call stopped", async () => {
  let more = null;
  for (let calls = 1; ; calls++) {
    const r = await digest(adapter, "x", more, most);
    if ("more" in r) {
      more = structuredClone(r.more);
      continue;
    }
    expect([calls, r.sha1, r.sha256]).toEqual([4, hex("sha1"), hex("sha256")]);
    break;
  }
  expect(await digest(adapter, "x", null)).toMatchObject({ sha1: hex("sha1"), sha256: hex("sha256") });
});

it("does not put two files together when it is changed in between", async () => {
  const r = await digest(adapter, "x", null, most);
  file.checksum = "etag-2";
  await expect(digest(adapter, "x", (r as { more: never }).more, most)).rejects.toThrow();
});

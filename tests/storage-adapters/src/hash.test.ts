import { hasherFor, hashOf, provesContent } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";

const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

describe("quickXorHash", () => {
  // rclone's published vectors (backend/onedrive/quickxorhash), taken from OneDrive.
  it.each([
    ["", "AAAAAAAAAAAAAAAAAAAAAAAAAAA="],
    ["Sg==", "SgAAAAAAAAAAAAAAAQAAAAAAAAA="],
    ["/aNzzCFPS/A=", "/RjFHJgRgicsAR4ACAAAAAAAAAA="],
    ["XoJ1AsoR4fDYJrDqYs4=", "XhBEHQSgjAiEAx7YPgEs1CEGZwA="],
    ["bU2j/0XYdgfPFD4691jV0AOUEUPR4Z5E", "bnLBiLpVgnxVkXhNsIAPdHAPLFQ="],
    ["0n7nl3YJtipy6yeUbVPWtc2h45WbF9u8hTz5tNwj3dZZwfXWkk+GN3g=", "YJLNK7JR64j9aODWfqDvEe/u6NU="],
  ])("of %s", (input, want) => expect(hashOf("quickxor", b64(input))).toBe(want));
});

describe("Dropbox content_hash", () => {
  it("of an empty file is SHA-256 of nothing", () => {
    expect(hashOf("content_hash", new Uint8Array())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
  it("hashes 4 MiB blocks, then the hashes", () => {
    const body = sampleBytes(4 * 1024 * 1024 + 5);
    const blocks = [body.subarray(0, 4 * 1024 * 1024), body.subarray(4 * 1024 * 1024)].map((b) => Buffer.from(hashOf("sha256", b), "hex"));
    expect(hashOf("content_hash", body)).toBe(hashOf("sha256", new Uint8Array(Buffer.concat(blocks))));
  });
});

it.each(["md5", "sha1", "sha256", "content_hash", "quickxor"] as const)("%s is the same however the bytes are split", (kind) => {
  const body = sampleBytes(9 * 1024 * 1024 + 7, 3);
  const h = hasherFor(kind);
  for (let at = 0, step = 1; at < body.byteLength; at += step, step = Math.min(step * 3 + 1, 5_000_001)) h.update(body.subarray(at, at + step));
  expect(h.digest()).toBe(hashOf(kind, body));
});

describe("provesContent", () => {
  it("trusts a matching content hash and refuses a different one", () => {
    expect(provesContent({ checksumKind: "md5", providerChecksum: "AB" }, { providerHash: "ab" })).toBe(true);
    expect(provesContent({ checksumKind: "md5", providerChecksum: "ab" }, { providerHash: "cd" })).toBe(false);
    expect(provesContent({ checksumKind: "quickxor", providerChecksum: "ab=" }, { providerHash: "AB=" })).toBe(false);
  });
  it("says it does not know for a multipart ETag or no checksum", () => {
    expect(provesContent({ checksumKind: "etag", providerChecksum: "ab" }, { providerHash: "ab" })).toBe(true);
    expect(provesContent({ checksumKind: "etag", providerChecksum: "ab-2" }, { providerHash: "ab" })).toBeNull();
    expect(provesContent({ checksumKind: "sha256", providerChecksum: null }, { providerHash: "ab" })).toBeNull();
  });
});

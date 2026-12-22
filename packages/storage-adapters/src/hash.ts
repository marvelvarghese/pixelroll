import { createHash } from "node:crypto";
import type { ChecksumKind } from "./types.js";

// Content hashes, computed while bytes stream through, in the kinds providers
// report (storage-hub design §4): so a copy can be verified against what the
// destination says it holds without reading it back.

export interface Hasher {
  update(bytes: Uint8Array): void;
  /** Hex, or base64 for quickxor, as the provider reports it. */
  digest(): string;
}

function native(algo: "md5" | "sha1" | "sha256"): Hasher {
  const h = createHash(algo);
  return { update: (b) => void h.update(b), digest: () => h.digest("hex") };
}

const DROPBOX_BLOCK = 4 * 1024 * 1024;

/** Dropbox `content_hash`: SHA-256 over the SHA-256 of each 4 MiB block. */
function contentHash(): Hasher {
  const outer = createHash("sha256");
  let block = createHash("sha256");
  let filled = 0;
  return {
    update(b) {
      let at = 0;
      while (at < b.byteLength) {
        const n = Math.min(DROPBOX_BLOCK - filled, b.byteLength - at);
        block.update(b.subarray(at, at + n));
        filled += n;
        at += n;
        if (filled === DROPBOX_BLOCK) {
          outer.update(block.digest());
          block = createHash("sha256");
          filled = 0;
        }
      }
    },
    digest() {
      if (filled) outer.update(block.digest());
      return outer.digest("hex");
    },
  };
}

const QX_BITS = 160;
const QX_SHIFT = 11;

/**
 * OneDrive `quickXorHash`: each byte is XORed into a 160-bit ring, 11 bits
 * further on than the last; the length is XORed into the last 8 bytes.
 * https://learn.microsoft.com/onedrive/developer/code-snippets/quickxorhash
 */
function quickXor(): Hasher {
  // One accumulator per position in the 160-byte cycle: byte i always lands on
  // bit (i * 11) % 160, so whole cycles fold with a plain XOR.
  const cycle = new Uint8Array(QX_BITS);
  let length = 0;
  return {
    update(b) {
      let p = length % QX_BITS;
      for (let i = 0; i < b.byteLength; i++) {
        cycle[p]! ^= b[i]!;
        if (++p === QX_BITS) p = 0;
      }
      length += b.byteLength;
    },
    digest() {
      const out = new Uint8Array(QX_BITS / 8);
      for (let i = 0; i < QX_BITS; i++) {
        const bit = (i * QX_SHIFT) % QX_BITS;
        const at = bit >> 3;
        const shifted = cycle[i]! << (bit & 7);
        out[at]! ^= shifted & 0xff;
        out[(at + 1) % out.length]! ^= shifted >> 8;
      }
      let n = BigInt(length);
      for (let i = out.length - 8; i < out.length; i++) {
        out[i]! ^= Number(n & 0xffn);
        n >>= 8n;
      }
      return btoa(String.fromCharCode(...out));
    },
  };
}

/** A hasher for a checksum kind; `etag` is taken as MD5, which it is for a single-part object. */
export function hasherFor(kind: ChecksumKind): Hasher {
  switch (kind) {
    case "md5":
    case "etag":
      return native("md5");
    case "sha1":
      return native("sha1");
    case "sha256":
      return native("sha256");
    case "content_hash":
      return contentHash();
    case "quickxor":
      return quickXor();
  }
}

export function hashOf(kind: ChecksumKind, bytes: Uint8Array): string {
  const h = hasherFor(kind);
  h.update(bytes);
  return h.digest();
}

/**
 * Does the provider's report prove the object holds these bytes?
 *  - true / false: it reports a content hash and it matches or does not
 *  - null: it reports nothing that can prove it (a multipart ETag, no
 *    checksum), so the caller must read the bytes back
 * An ETag that differs from the MD5 proves nothing (multipart, SSE-KMS), so
 * only a match counts. The SHA-256 we store as metadata is our own claim, not
 * the provider's, so it never counts here.
 */
export function provesContent(
  stored: { providerChecksum: string | null; checksumKind: ChecksumKind },
  expected: { providerHash: string },
): boolean | null {
  const reported = stored.providerChecksum;
  if (stored.checksumKind === "etag") {
    if (reported?.toLowerCase() === expected.providerHash.toLowerCase()) return true;
    return null;
  }
  if (!reported) return null;
  if (stored.checksumKind === "quickxor") return reported === expected.providerHash;
  return reported.toLowerCase() === expected.providerHash.toLowerCase();
}

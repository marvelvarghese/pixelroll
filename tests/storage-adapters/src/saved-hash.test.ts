import { createHash, randomBytes } from "node:crypto";
import { hashOf, restoreHasher, savableHasher, type SavableKind } from "@saas/storage-adapters";

const KINDS: SavableKind[] = ["md5", "sha1", "sha256", "content_hash", "quickxor"];

describe("hashes that can be saved", () => {
  const big = new Uint8Array(randomBytes(9 * 1024 * 1024 + 17));

  it.each(KINDS)("%s is the same as the one that cannot, at every length around a block", (kind) => {
    for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 159, 160, 161, 1000]) {
      const h = savableHasher(kind);
      h.update(big.subarray(0, n));
      expect([n, h.digest()]).toEqual([n, hashOf(kind, big.subarray(0, n))]);
    }
  });

  it.each(KINDS)("%s goes on from a saved state, however the bytes are cut", (kind) => {
    let h = savableHasher(kind);
    let at = 0;
    while (at < big.byteLength) {
      const n = Math.min(big.byteLength - at, 1 + Math.floor(Math.random() * 1_500_000));
      h.update(big.subarray(at, at + n));
      at += n;
      expect(h.digest()).toBe(h.digest());
      h = restoreHasher(kind, JSON.parse(JSON.stringify(h.save())) as string);
    }
    expect(h.digest()).toBe(hashOf(kind, big));
  });

  it("counts lengths over 2^32 bits", () => {
    // 600 MB of one block again and again: the length no longer fits in 32 bits.
    const block = big.subarray(0, 6_000_000);
    const [mine, real] = [savableHasher("sha1"), createHash("sha1")];
    for (let i = 0; i < 100; i++) {
      mine.update(block);
      real.update(block);
    }
    expect(mine.digest()).toBe(real.digest("hex"));
  });

  it("refuses a state of another kind", () => {
    expect(() => restoreHasher("sha256", savableHasher("sha1").save())).toThrow(RangeError);
  });
});

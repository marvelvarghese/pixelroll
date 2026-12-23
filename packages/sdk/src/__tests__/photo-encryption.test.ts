import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decryptFile, decryptRange, decryptStream, encryptedSize, encryptFile, encryptStream, LibraryKey, newFileId, newLibraryKey, openMetadata, openWithPassphrase, openWithRecoveryKey, PBKDF2_ITERATIONS, readEncryptedHeader, sealMetadata } from "../photo-encryption.js";

const MB = 1024 * 1024;
const FIRST = MB - 56;
const REST = MB - 16;
function sample(size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let at = 0; at < size; at += 65536) crypto.getRandomValues(out.subarray(at, Math.min(size, at + 65536)));
  return out;
}
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const unhex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
const WORDS = "correct horse battery staple";
/** Few rounds, so that a test takes no second. */
const fast = { iterations: 1000 };

describe("a library's key", () => {
  it("opens with its passphrase, however that is typed, and with no other", async () => {
    const key = await newLibraryKey();
    const kept = await key.wrap("Crème brûlée à midi", fast);
    expect((await openWithPassphrase(kept, "Creme brulee a midi".replace("Creme", "Crème").replace("brulee", "brûlée").replace(" a ", " à "))).check).toBe(key.check);
    expect((await openWithPassphrase(kept, "Crème brûlée à midi".normalize("NFD"))).check).toBe(key.check);
    await expect(openWithPassphrase(kept, "creme brulee a midi")).rejects.toMatchObject({ code: "wrong_key" });
    await expect(key.wrap("short one")).rejects.toMatchObject({ code: "weak_passphrase" });
  });

  it("is wrapped as strongly as is advised, and nothing of it or the passphrase is in what is kept", async () => {
    const key = await newLibraryKey();
    const kept = await key.wrap(WORDS);
    expect(kept.kdf).toMatchObject({ name: "PBKDF2", hash: "SHA-256", iterations: PBKDF2_ITERATIONS });
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(600_000);
    const raw = Buffer.from((key as unknown as { raw: Uint8Array }).raw);
    const said = JSON.stringify(kept);
    for (const secret of [WORDS, raw.toString("hex"), raw.toString("base64")]) expect(said).not.toContain(secret);
    expect(Buffer.from(kept.wrappedKey, "base64").includes(raw)).toBe(false);
    // Wrapped twice it is two different things.
    expect((await key.wrap(WORDS, fast)).wrappedKey).not.toBe((await key.wrap(WORDS, fast)).wrappedKey);
  });

  it("a new passphrase opens the same photos, and the old one no longer does", async () => {
    const key = await newLibraryKey();
    const photo = await encryptFile(key, newFileId(), "original", sample(100));
    const first = await key.wrap(WORDS, fast);
    const again = await (await openWithPassphrase(first, WORDS)).wrap("another set of words entirely", fast);
    expect((await decryptFile(await openWithPassphrase(again, "another set of words entirely"), photo)).byteLength).toBe(100);
    await expect(openWithPassphrase(again, WORDS)).rejects.toMatchObject({ code: "wrong_key" });
  });
});

describe("the recovery key", () => {
  it("restores the library with nothing else, as a person would type it", async () => {
    const key = await newLibraryKey();
    const plain = sample(5000);
    const photo = await encryptFile(key, newFileId(), "original", plain);
    const kit = await key.recoveryKey();
    expect(kit).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){11}[0-9A-HJKMNP-TV-Z]{5}$/);
    for (const typed of [kit, kit.toLowerCase(), kit.replace(/-/g, " "), kit.replace(/-/g, ""), kit.replace(/0/g, "O").replace(/1/g, "l")]) {
      const back = await openWithRecoveryKey(typed);
      expect([back.keyId, back.check]).toEqual([key.keyId, key.check]);
      expect(same(await decryptFile(back, photo), plain)).toBe(true);
    }
  });

  it("a slip of the pen is noticed, whichever letter it is", async () => {
    const kit = await (await newLibraryKey()).recoveryKey();
    const letters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    for (let i = 0; i < kit.length; i++) {
      if (kit[i] === "-") continue;
      const typed = kit.slice(0, i) + letters[(letters.indexOf(kit[i]!) + 7) % 32] + kit.slice(i + 1);
      // The last letter's spare bits say nothing.
      if (i === kit.length - 1) continue;
      await expect(openWithRecoveryKey(typed)).rejects.toMatchObject({ code: "not_a_recovery_key" });
    }
    for (const typed of ["", "hello", kit.slice(0, -6), `${kit}-AAAAA`, kit.replace(/^...../, "!!!!!")]) await expect(openWithRecoveryKey(typed)).rejects.toMatchObject({ code: "not_a_recovery_key" });
  });

  it("is not opened as another library's, nor with a count of rounds that would never end", async () => {
    const [a, b] = [await newLibraryKey(), await newLibraryKey()];
    const [mine, theirs] = [await a.wrap(WORDS, fast), await b.wrap(WORDS, fast)];
    expect((await openWithPassphrase(mine, WORDS, { keyId: a.keyId })).check).toBe(a.check);
    await expect(openWithPassphrase(theirs, WORDS, { keyId: a.keyId })).rejects.toMatchObject({ code: "wrong_key" });
    for (const iterations of [4_000_000_000, 0, Number.NaN]) await expect(openWithPassphrase({ ...mine, kdf: { ...mine.kdf, iterations } }, WORDS)).rejects.toMatchObject({ code: "damaged" });
  });

  it("of another library is told apart", async () => {
    const [a, b] = [await newLibraryKey(), await newLibraryKey()];
    const kept = await a.wrap(WORDS, fast);
    await expect(openWithRecoveryKey(await b.recoveryKey(), kept)).rejects.toMatchObject({ code: "wrong_key" });
    expect((await openWithRecoveryKey(await a.recoveryKey(), kept)).check).toBe(a.check);
  });

  it("is enough without PixelRoll: the script, which shares no code with this, reads every photo", async () => {
    const key = await newLibraryKey();
    const dir = mkdtempSync(join(tmpdir(), "pxe-"));
    try {
      mkdirSync(join(dir, "in", "2026", "12"), { recursive: true });
      const sizes = [0, 1, FIRST - 1, FIRST, FIRST + 1, FIRST + REST, FIRST + REST + 1, 2_500_000];
      const files = await Promise.all(sizes.map(async (n, i) => {
        const plain = sample(n);
        if (n > 4) plain.set([0xff, 0xd8, 0xff]);
        writeFileSync(join(dir, "in", i % 2 ? "2026/12" : "2026", `ast_${i}.pxe`), await encryptFile(key, newFileId(), "original", plain));
        return plain;
      }));
      writeFileSync(join(dir, "in", "thumb.pxe"), await encryptFile(key, newFileId(), "thumbnail", sample(9)));
      writeFileSync(join(dir, "in", "holiday.txt"), "not a photo");
      const run = (typed: string, to: string) => spawnSync(process.execPath, [join(import.meta.dirname, "../../decrypt-photos.mjs"), join(dir, "in"), join(dir, to)], { input: `${typed}\n`, encoding: "utf8" });
      const ok = run((await key.recoveryKey()).toLowerCase(), "out");
      expect([ok.status, ok.stdout.trim()]).toEqual([0, `${sizes.length} photos decrypted.`]);
      for (const [i, plain] of files.entries()) expect(same(readFileSync(join(dir, "out", `ast_${i}${plain.byteLength > 4 ? ".jpg" : ".bin"}`)), plain)).toBe(true);
      expect(readdirSync(join(dir, "out"))).toHaveLength(sizes.length);
      const other = run(await (await newLibraryKey()).recoveryKey(), "none");
      expect([other.status, readdirSync(join(dir, "none"))]).toEqual([1, []]);
      expect(run("nonsense", "none").stderr).toContain("not a recovery key");
      // One changed byte.
      const path = join(dir, "in", "2026", "ast_2.pxe");
      const b = readFileSync(path);
      b[500]! ^= 1;
      writeFileSync(path, b);
      expect(run(await key.recoveryKey(), "out2").stdout.trim()).toBe(`${sizes.length - 1} photos decrypted, 1 not.`);
    } finally {
      rmSync(dir, { recursive: true });
    }
  }, 30_000);
});

describe("a file", () => {
  it("comes back as it was, whatever its size, and is as large as was said", async () => {
    const key = await newLibraryKey();
    for (const n of [0, 1, 1000, FIRST - 1, FIRST, FIRST + 1, FIRST + REST - 1, FIRST + REST, FIRST + REST + 1, 3 * MB]) {
      const plain = sample(n);
      const id = newFileId();
      const sealed = await encryptFile(key, id, "original", plain);
      expect([n, sealed.byteLength]).toEqual([n, encryptedSize(n)]);
      expect(readEncryptedHeader(sealed)).toEqual({ part: "original", fileId: id, keyId: key.keyId });
      expect(same(await decryptFile(key, sealed, { fileId: id, part: "original" }), plain)).toBe(true);
    }
  });

  // Made with Google's Tink for Go (AES256_GCM_HKDF_1MB) and a library key of the bytes 0 to 31.
  // Larger files, up to 3.5 MB and at every edge of a piece, were read by Tink and by this, each from the other, when this was written.
  it.each([
    ["original", "", "5058454e433030310100000000000000abababababababababababababababab702066388037fe5b28d34e29c274088d8c73a96fa6305c57f079132c964c1c14cf8ef955a3c82e5e087963792ae23f4d4dfed2bd44a3231b5404c8c396189755"],
    ["original", "a photo", "5058454e433030310100000000000000abababababababababababababababab702066388037fe5b28c150dd0d04288c7ba5c637ac91b84c12e9a552cdb49553f67c4c90ed9d127a1ae318b33972b5d9a5199e9977684c62f513b19bf7085b7e930ea40756a496"],
    ["thumbnail", "a thumbnail, somewhat longer than one block of AES", "5058454e433030310200000000000000abababababababababababababababab702066388037fe5b28c3d63507b5b5eb9bd685d78d29dd66fd1d5edf4608b60b9664a5ac8f2b5da58dd8d18d1cc38c9dd3dc89d0ef63d6a03eeb565ced5073ef6996170347c0faf342ad4fa701fb45b05cae9e070dca6422c075d8a7390bcaee63180a3369247db0485ed49a17afffedf632"],
  ] as const)("made by Tink is read here: %s %s", async (part, plain, sealed) => {
    const key = await LibraryKey.of(Uint8Array.from({ length: 32 }, (_, i) => i));
    expect(new TextDecoder().decode(await decryptFile(key, unhex(sealed), { fileId: "ab".repeat(16), part }))).toBe(plain);
  });

  it("changed in any byte is refused", async () => {
    const key = await newLibraryKey();
    const sealed = await encryptFile(key, newFileId(), "original", sample(40));
    for (let i = 0; i < sealed.byteLength; i++) {
      const b = sealed.slice();
      b[i]! ^= 1;
      await expect(decryptFile(key, b)).rejects.toMatchObject({ name: "PhotoEncryptionError" });
    }
  });

  it("cut short, with a piece missing, doubled or out of order, is refused", async () => {
    const key = await newLibraryKey();
    const sealed = await encryptFile(key, newFileId(), "original", sample(3 * MB));
    const at = (i: number) => 40 + i * MB;
    const [head, a, b, rest] = [sealed.slice(0, at(1)), sealed.slice(at(1), at(2)), sealed.slice(at(2), at(3)), sealed.slice(at(3))];
    const join = (...p: Uint8Array[]) => new Uint8Array(Buffer.concat(p));
    for (const bad of [join(head), join(head, a), join(head, a, b), join(head, b, a, rest), join(head, a, a, b, rest), join(head, a, rest), join(head, a, b, rest, rest), sealed.slice(0, -1), sealed.slice(0, 80), sealed.slice(0, 10), new Uint8Array(0)]) await expect(decryptFile(key, bad)).rejects.toMatchObject({ code: "damaged" });
  });

  it("is not taken for another: not a thumbnail for a photo, nor one photo's for the next, nor another library's", async () => {
    const [key, other] = [await newLibraryKey(), await newLibraryKey()];
    const id = newFileId();
    const thumb = await encryptFile(key, id, "thumbnail", sample(10));
    await expect(decryptFile(key, thumb, { part: "original" })).rejects.toMatchObject({ code: "damaged" });
    await expect(decryptFile(key, thumb, { fileId: newFileId() })).rejects.toMatchObject({ code: "damaged" });
    await expect(decryptFile(other, thumb)).rejects.toMatchObject({ code: "wrong_key" });
    // Nor when its header is made to say so.
    const passed = thumb.slice();
    passed[8] = 1;
    await expect(decryptFile(key, passed, { fileId: id, part: "original" })).rejects.toMatchObject({ code: "damaged" });
  });

  it("encrypted twice is two different files, each with a key of its own", async () => {
    const key = await newLibraryKey();
    const plain = sample(100);
    const [a, b] = [await encryptFile(key, "00".repeat(16), "original", plain), await encryptFile(key, "00".repeat(16), "original", plain)];
    expect(same(a.slice(0, 41), b.slice(0, 41))).toBe(true);
    expect(same(a.slice(41, 73), b.slice(41, 73))).toBe(false);
    expect(same(a.slice(80), b.slice(80))).toBe(false);
  });

  it("is read from the middle, asking for no more than is needed", async () => {
    const key = await newLibraryKey();
    const plain = sample(3 * MB + 17);
    const sealed = await encryptFile(key, newFileId(), "original", plain);
    const asked: number[] = [];
    const read = async (offset: number, length: number) => (asked.push(length), sealed.slice(offset, offset + length));
    for (const [offset, length] of [[0, 1], [FIRST - 1, 2], [FIRST, REST], [FIRST + REST - 5, 10], [plain.byteLength - 1, 1], [plain.byteLength - 3, 100], [0, plain.byteLength], [5 * MB, 1]] as const) {
      asked.length = 0;
      expect(same(await decryptRange(key, sealed.byteLength, read, { offset, length }), plain.slice(offset, offset + length))).toBe(true);
      expect(asked.reduce((n, x) => n + x, 0)).toBeLessThanOrEqual(80 + (Math.ceil(length / REST) + 2) * MB);
    }
    // The last piece passed off as one in the middle, or the file as shorter than it is.
    await expect(decryptRange(key, sealed.byteLength - 1000, read, { offset: plain.byteLength - 2000, length: 10 })).rejects.toMatchObject({ code: "damaged" });
    await expect(decryptRange(key, 40 + MB, read, { offset: 0, length: 10 })).rejects.toMatchObject({ code: "damaged" });
    // Said to end where a last piece would be empty: every piece before it is right, and the end is not.
    const cut = 40 + 2 * MB + 16;
    for (const offset of [FIRST + REST - 900, FIRST + REST + 5]) await expect(decryptRange(key, cut, async (at, n) => sealed.slice(0, cut).slice(at, at + n), { offset, length: 5000 })).rejects.toMatchObject({ code: "damaged" });
    for (const size of [10, 90, 40 + 2 * MB + 3]) await expect(decryptRange(key, size, read, { offset: 0, length: 10 })).rejects.toMatchObject({ code: "damaged" });
  });

  it("streams: little is held at a time, and a reader who leaves stops it", async () => {
    const key = await newLibraryKey();
    let made = 0;
    let stopped = false;
    const source = () => new ReadableStream<Uint8Array>({ pull: (o) => (made++, o.enqueue(new Uint8Array(64 * 1024))), cancel: () => void (stopped = true) }, { highWaterMark: 0 });
    const reader = decryptStream(key, encryptStream(key, newFileId(), "original", source())).getReader();
    expect((await reader.read()).value!.byteLength).toBe(FIRST);
    expect(made).toBeLessThan(80);
    await reader.cancel();
    expect(stopped).toBe(true);
  });
});

it("a photo's words are sealed, and the same photo has the same tag in one library only", async () => {
  const [key, other] = [await newLibraryKey(), await newLibraryKey()];
  const id = newFileId();
  const sealed = await sealMetadata(key, id, { name: "Grandma’s 90th.jpg", gps: { lat: 10.5, lon: 76.2 } });
  expect(atob(sealed)).not.toContain("Grandma");
  expect(await openMetadata(key, id, sealed)).toEqual({ name: "Grandma’s 90th.jpg", gps: { lat: 10.5, lon: 76.2 } });
  await expect(openMetadata(key, newFileId(), sealed)).rejects.toMatchObject({ code: "damaged" });
  const photo = sample(1000);
  expect(await key.duplicateTag(photo)).toMatch(/^[0-9a-f]{40}$/);
  expect(await key.duplicateTag(photo)).toBe(await key.duplicateTag(new Blob([photo as BlobPart])));
  expect(await other.duplicateTag(photo)).not.toBe(await key.duplicateTag(photo));
  expect(await key.duplicateTag(photo.slice(1))).not.toBe(await key.duplicateTag(photo));
});

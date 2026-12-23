import type { LibraryEncryption } from "@saas/contracts/photos";

// Client-side encryption of a photo library (placement design §4; PXP-13). All of
// it happens here, in the app of the person whose photos they are. PixelRoll's
// servers and the storage providers get what comes out, and never a passphrase
// or a key they could read a photo with.
//
// Only Web Crypto and constructions others have designed and reviewed:
//
//   the library key   32 random bytes, made once.
//   passphrase        PBKDF2 with SHA-256 makes a key of it, which wraps the
//                     library key with AES-256-GCM. The server keeps the wrapped
//                     key, the salt and the count. A new passphrase wraps the
//                     same key again; no file changes.
//   recovery key      the library key itself, written so that it can be printed
//                     and typed. It works without PixelRoll (decrypt-photos.mjs).
//   files             Tink's streaming AEAD, AES256_GCM_HKDF_1MB: HKDF-SHA-256
//                     makes a key for each file from a random salt, and each piece
//                     of 1 MiB is AES-GCM with its number and whether it is the
//                     last in its nonce. So pieces cannot be changed, moved, left
//                     out or cut off without it being noticed, and a video can be
//                     read from the middle.
//                     https://developers.google.com/tink/streaming-aead/aes_gcm_hkdf_streaming
//
// A file is a header in the clear and then the Tink stream, with the header as
// the stream's associated data, so that it is as protected as the rest:
//
//   0   8  "PXENC001"
//   8   1  what it is: 1 original, 2 thumbnail, 3 preview, 4 metadata
//   9   7  0
//   16 16  random, the same for all files of one photo
//   32  8  which library key
//
// Without the passphrase and without the recovery key the photos are gone. There
// is nobody who could bring them back, PixelRoll included.

export const PXENC_HEADER = 40;
const MAGIC = "PXENC001";
const SEGMENT = 1024 * 1024;
const STREAM_HEADER = 40;
const TAG = 16;
const FIRST = SEGMENT - STREAM_HEADER - TAG;
const REST = SEGMENT - TAG;
/** OWASP's figure for PBKDF2 with SHA-256. */
export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSPHRASE = 12;

export type PhotoPart = "original" | "thumbnail" | "preview" | "metadata";
const PARTS: PhotoPart[] = ["original", "thumbnail", "preview", "metadata"];

export type PhotoEncryptionProblem =
  /** The passphrase, or the recovery key, does not open this library. */
  | "wrong_key"
  /** What was typed is no recovery key: a letter is wrong or missing. */
  | "not_a_recovery_key"
  | "weak_passphrase"
  /** The file was changed, cut short, or is not what it was asked for as. */
  | "damaged";
export class PhotoEncryptionError extends Error {
  constructor(
    readonly code: PhotoEncryptionProblem,
    message: string,
  ) {
    super(message);
    this.name = "PhotoEncryptionError";
  }
}

type Bytes = Uint8Array<ArrayBuffer>;
const utf8 = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;
const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string): Bytes => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const base64 = (b: Uint8Array): string => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(""));
const unbase64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));
function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

const hkdfKey = (raw: Bytes) => crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveBits"]);
const hkdf = async (key: CryptoKey, salt: Uint8Array, info: Uint8Array, bytes: number): Promise<Bytes> => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as Bytes, info: info as Bytes }, key, bytes * 8));

/** A library's key, opened. It lives in the app's memory for as long as the app keeps it. */
export class LibraryKey {
  private constructor(
    /** Which library key this is: said in every file it encrypts. */
    readonly keyId: string,
    /** Tells one library key from another without giving anything of it away. */
    readonly check: string,
    private readonly raw: Bytes,
    private readonly files: CryptoKey,
    private readonly dedupe: CryptoKey,
  ) {}

  /** @internal */
  static async of(raw: Bytes): Promise<LibraryKey> {
    const root = await hkdfKey(raw);
    const none = new Uint8Array(0);
    const [id, check, files, dedupe] = await Promise.all([hkdf(root, none, utf8("pixelroll library key id"), 8), hkdf(root, none, utf8("pixelroll library key check"), 16), hkdf(root, none, utf8("pixelroll files"), 32), hkdf(root, none, utf8("pixelroll duplicates"), 32)]);
    return new LibraryKey(hex(id), hex(check), raw, await hkdfKey(files), await crypto.subtle.importKey("raw", dedupe, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]));
  }

  /**
   * The recovery key: for a person to print and put away. Whoever has it can read
   * every photo of the library, now and later.
   */
  async recoveryKey(): Promise<string> {
    const body = concat(Uint8Array.of(1), this.raw);
    const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", body)).slice(0, 4);
    return (base32(concat(body, sum)).match(/.{1,5}/g) ?? []).join("-");
  }

  /** The library key wrapped with a passphrase, as the server keeps it. */
  async wrap(passphrase: string, opts: { iterations?: number } = {}): Promise<LibraryEncryption> {
    if ([...passphrase.normalize("NFKC")].length < MIN_PASSPHRASE) throw new PhotoEncryptionError("weak_passphrase", `A passphrase has at least ${MIN_PASSPHRASE} characters; four or five unrelated words are good`);
    const [salt, iv] = [random(16), random(12)];
    const iterations = opts.iterations ?? PBKDF2_ITERATIONS;
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(`pixelroll library key ${this.keyId}`) }, await passphraseKey(passphrase, salt, iterations), this.raw));
    return { keyId: this.keyId, keyCheck: this.check, kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: base64(salt) }, wrappedKey: base64(concat(iv, sealed)) };
  }

  /** Same photo, same tag, within this library only: how the server finds a duplicate without knowing the photo. */
  async duplicateTag(file: Blob | Uint8Array): Promise<string> {
    const bytes = file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
    const digest = await crypto.subtle.digest("SHA-256", bytes as Bytes);
    return hex(new Uint8Array(await crypto.subtle.sign("HMAC", this.dedupe, digest)).slice(0, 20));
  }

  /** @internal The key of one file, from its salt. */
  async fileKey(salt: Uint8Array, header: Uint8Array, use: "encrypt" | "decrypt"): Promise<CryptoKey> {
    return crypto.subtle.importKey("raw", await hkdf(this.files, salt, header, 32), "AES-GCM", false, [use]);
  }
}

async function passphraseKey(passphrase: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  // The same letters can be typed as different characters on another device.
  const base = await crypto.subtle.importKey("raw", utf8(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export const newLibraryKey = (): Promise<LibraryKey> => LibraryKey.of(random(32));

/** More than this is not a safer library but a server that wants to keep the app busy. */
const MAX_ITERATIONS = 10_000_000;

/**
 * Opens a library with its passphrase. `keyId` is the one this device knows the
 * library by, from the first time: with it, another library's key that the
 * server gives out in its place is refused.
 */
export async function openWithPassphrase(kept: LibraryEncryption, passphrase: string, opts: { keyId?: string } = {}): Promise<LibraryKey> {
  if (opts.keyId !== undefined && opts.keyId !== kept.keyId) throw new PhotoEncryptionError("wrong_key", "The server gave another key than this library's");
  if (!(kept.kdf.iterations >= 1 && kept.kdf.iterations <= MAX_ITERATIONS)) throw new PhotoEncryptionError("damaged", "The server's record of this library's key is not right");
  const sealed = unbase64(kept.wrappedKey);
  const kek = await passphraseKey(passphrase, unbase64(kept.kdf.salt), kept.kdf.iterations);
  const raw = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12), additionalData: utf8(`pixelroll library key ${kept.keyId}`) }, kek, sealed.slice(12)).catch(() => {
    throw new PhotoEncryptionError("wrong_key", "That is not this library's passphrase");
  });
  const key = await LibraryKey.of(new Uint8Array(raw));
  if (key.keyId !== kept.keyId) throw new PhotoEncryptionError("wrong_key", "The server gave another key than this library's");
  return key;
}

/** Opens a library with its recovery key as a person typed it. With `kept`, also makes sure that it is this library's. */
export async function openWithRecoveryKey(typed: string, kept?: Pick<LibraryEncryption, "keyId" | "keyCheck">): Promise<LibraryKey> {
  const b = unbase32(typed);
  const wrong = () => new PhotoEncryptionError("not_a_recovery_key", "That is not a recovery key; compare it letter by letter with the printed one");
  if (b?.byteLength !== 37 || b[0] !== 1) throw wrong();
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", b.slice(0, 33))).slice(0, 4);
  if (hex(sum) !== hex(b.slice(33))) throw wrong();
  const key = await LibraryKey.of(b.slice(1, 33));
  if (kept && (kept.keyId !== key.keyId || kept.keyCheck !== key.check)) throw new PhotoEncryptionError("wrong_key", "That recovery key belongs to another library");
  return key;
}

// Crockford's base 32: no I, L, O or U, and what is mistaken for them is read right.
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function base32(b: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const x of b) {
    value = (value << 8) | x;
    for (bits += 8; bits >= 5; bits -= 5) out += LETTERS[(value >> (bits - 5)) & 31];
    value &= 31;
  }
  return bits ? out + LETTERS[(value << (5 - bits)) & 31] : out;
}
function unbase32(typed: string): Bytes | null {
  const s = typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of s) {
    const x = LETTERS.indexOf(c);
    if (x < 0) return null;
    value = ((value << 5) | x) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 255);
    }
  }
  return Uint8Array.from(out);
}

// ── Files ────────────────────────────────────────────────────────────────────

/** 32 hex digits: what the files of one photo have in common. */
export const newFileId = (): string => hex(random(16));

/** How large a file is once it is encrypted. */
export function encryptedSize(plain: number): number {
  const segments = plain <= FIRST ? 1 : 1 + Math.ceil((plain - FIRST) / REST);
  return PXENC_HEADER + STREAM_HEADER + plain + TAG * segments;
}

function headerOf(key: LibraryKey, fileId: string, part: PhotoPart): Bytes {
  if (!/^[0-9a-f]{32}$/.test(fileId)) throw new RangeError("fileId: 32 hex digits");
  return concat(utf8(MAGIC), Uint8Array.of(PARTS.indexOf(part) + 1), new Uint8Array(7), unhex(fileId), unhex(key.keyId));
}

/** What an encrypted file says of itself, without a key. Null when it is none. */
export function readEncryptedHeader(b: Uint8Array): { part: PhotoPart; fileId: string; keyId: string } | null {
  if (b.byteLength < PXENC_HEADER || new TextDecoder().decode(b.subarray(0, 8)) !== MAGIC) return null;
  const part = PARTS[b[8]! - 1];
  return part ? { part, fileId: hex(b.subarray(16, 32)), keyId: hex(b.subarray(32, 40)) } : null;
}

/** Tink's nonce: seven random bytes, the segment's number, and whether it is the last. */
function nonce(prefix: Uint8Array, segment: number, last: boolean): Bytes {
  const out = new Uint8Array(12);
  out.set(prefix);
  new DataView(out.buffer).setUint32(7, segment);
  out[11] = last ? 1 : 0;
  return out;
}

const streamOf = (chunks: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>(
    {
      async pull(out) {
        const { done, value } = await chunks.next();
        if (done) out.close();
        else out.enqueue(value);
      },
      cancel: async () => void (await chunks.return(undefined)),
    },
    { highWaterMark: 0 },
  );

/** Cuts a stream into a first piece and others of a given size, and says which is the last: there is always one. */
async function* pieces(body: ReadableStream<Uint8Array>, first: number, rest: number): AsyncGenerator<{ bytes: Bytes; last: boolean }> {
  const reader = body.getReader();
  let held: Uint8Array[] = [];
  let have = 0;
  let size = first;
  let ended = false;
  try {
    for (;;) {
      // More than a piece, so that this one is known not to be the last.
      while (!ended && have <= size) {
        const { done, value } = await reader.read();
        if (done) ended = true;
        else {
          held.push(value);
          have += value.byteLength;
        }
      }
      const all = concat(...held);
      const last = ended && have <= size;
      yield { bytes: all.slice(0, size), last };
      if (last) return;
      held = [all.subarray(size)];
      have = held[0]!.byteLength;
      size = rest;
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Encrypts a file as it streams through. */
export function encryptStream(key: LibraryKey, fileId: string, part: PhotoPart, plain: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  return streamOf(
    (async function* () {
      const header = headerOf(key, fileId, part);
      const [salt, prefix] = [random(32), random(7)];
      const k = await key.fileKey(salt, header, "encrypt");
      yield concat(header, Uint8Array.of(STREAM_HEADER), salt, prefix);
      let i = 0;
      for await (const { bytes, last } of pieces(plain, FIRST, REST)) yield new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce(prefix, i++, last) }, k, bytes));
    })(),
  );
}

const damaged = (what = "This file was changed or cut short since it was encrypted") => new PhotoEncryptionError("damaged", what);

/** Checks a file's header against what was asked for, and makes its key. */
async function begin(key: LibraryKey, head: Uint8Array, want: { fileId?: string; part?: PhotoPart }): Promise<{ k: CryptoKey; prefix: Bytes }> {
  const h = readEncryptedHeader(head);
  if (!h || head.byteLength < PXENC_HEADER + STREAM_HEADER || head[PXENC_HEADER] !== STREAM_HEADER) throw damaged("This is not a file PixelRoll encrypted");
  if (h.keyId !== key.keyId) throw new PhotoEncryptionError("wrong_key", "This file belongs to another library");
  if ((want.fileId && h.fileId !== want.fileId) || (want.part && h.part !== want.part)) throw damaged("This is another file than the one that was asked for");
  const at = PXENC_HEADER + 1;
  return { k: await key.fileKey(head.slice(at, at + 32), head.slice(0, PXENC_HEADER), "decrypt"), prefix: head.slice(at + 32, at + 39) as Bytes };
}
const openSegment = async (k: CryptoKey, prefix: Bytes, i: number, last: boolean, sealed: Bytes): Promise<Bytes> =>
  new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce(prefix, i, last) }, k, sealed).catch(() => {
      throw damaged();
    }),
  );

/** Decrypts a file as it streams through. Everything it gives out was checked; one that was cut short ends in an error. */
export function decryptStream(key: LibraryKey, sealed: ReadableStream<Uint8Array>, want: { fileId?: string; part?: PhotoPart } = {}): ReadableStream<Uint8Array> {
  return streamOf(
    (async function* () {
      let state: { k: CryptoKey; prefix: Bytes } | null = null;
      let i = 0;
      for await (const { bytes, last } of pieces(sealed, PXENC_HEADER + SEGMENT, SEGMENT)) {
        let body = bytes;
        if (!state) {
          state = await begin(key, bytes, want);
          body = bytes.slice(PXENC_HEADER + STREAM_HEADER);
        }
        yield await openSegment(state.k, state.prefix, i++, last, body);
      }
    })(),
  );
}

/**
 * Reads part of an encrypted file, a video's middle, by asking `read` for no more
 * of it than is needed. `sizeBytes` is the encrypted file's, as the server says;
 * what reaches the end that follows from it is given out only when that is the
 * file's true end.
 */
export async function decryptRange(key: LibraryKey, sizeBytes: number, read: (offset: number, length: number) => Promise<Uint8Array>, range: { offset: number; length: number }, want: { fileId?: string; part?: PhotoPart } = {}): Promise<Uint8Array> {
  const segments = Math.max(1, Math.ceil((sizeBytes - PXENC_HEADER) / SEGMENT));
  const plain = sizeBytes - PXENC_HEADER - STREAM_HEADER - TAG * segments;
  const lastAt = segments === 1 ? PXENC_HEADER + STREAM_HEADER : PXENC_HEADER + (segments - 1) * SEGMENT;
  if (plain < 0 || sizeBytes - lastAt < TAG) throw damaged();
  const end = Math.min(plain, range.offset + range.length);
  const { k, prefix } = await begin(key, await read(0, PXENC_HEADER + STREAM_HEADER), want);
  if (range.offset + range.length >= plain) {
    // Is this the end? Only the last segment says so.
    const tail = await read(lastAt, sizeBytes - lastAt);
    if (tail.byteLength !== sizeBytes - lastAt) throw damaged();
    await openSegment(k, prefix, segments - 1, true, tail as Bytes);
  }
  if (range.offset >= end) return new Uint8Array(0);
  const segmentOf = (at: number) => (at < FIRST ? 0 : 1 + Math.floor((at - FIRST) / REST));
  const startOf = (i: number) => (i === 0 ? 0 : FIRST + (i - 1) * REST);
  const [from, to] = [segmentOf(range.offset), segmentOf(end - 1)];
  const at = from === 0 ? PXENC_HEADER + STREAM_HEADER : PXENC_HEADER + from * SEGMENT;
  const stop = Math.min(sizeBytes, PXENC_HEADER + (to + 1) * SEGMENT);
  const sealed = await read(at, stop - at);
  if (sealed.byteLength !== stop - at) throw damaged();
  const out: Uint8Array[] = [];
  for (let i = from, p = 0; i <= to; i++) {
    const n = Math.min(sealed.byteLength - p, i === 0 ? SEGMENT - STREAM_HEADER : SEGMENT);
    out.push(await openSegment(k, prefix, i, i === segments - 1, sealed.slice(p, p + n) as Bytes));
    p += n;
  }
  const all = concat(...out);
  return all.slice(range.offset - startOf(from), end - startOf(from));
}

const bodyOf = (b: Blob | Uint8Array) => (b instanceof Uint8Array ? new Blob([b as Bytes]) : b).stream() as ReadableStream<Uint8Array>;
const collect = async (s: ReadableStream<Uint8Array>): Promise<Bytes> => new Uint8Array(await new Response(s as ReadableStream<Bytes>).arrayBuffer());

export const encryptFile = (key: LibraryKey, fileId: string, part: PhotoPart, plain: Blob | Uint8Array): Promise<Bytes> => collect(encryptStream(key, fileId, part, bodyOf(plain)));
export const decryptFile = (key: LibraryKey, sealed: Blob | Uint8Array, want: { fileId?: string; part?: PhotoPart } = {}): Promise<Bytes> => collect(decryptStream(key, bodyOf(sealed), want));

/** What people may know of a photo and the server may not: its name, its type, its camera, its place. */
export type SealedMetadata = Record<string, unknown> & { name?: string; mime?: string };
export const sealMetadata = async (key: LibraryKey, fileId: string, data: SealedMetadata): Promise<string> => base64(await encryptFile(key, fileId, "metadata", utf8(JSON.stringify(data))));
export const openMetadata = async (key: LibraryKey, fileId: string, sealed: string): Promise<SealedMetadata> => readMetadataJson(new TextDecoder().decode(await decryptFile(key, unbase64(sealed), { fileId, part: "metadata" })));
/** Whoever has the key can write anything in it: a name or a type that is no text is left out. */
function readMetadataJson(text: string): SealedMetadata {
  const v: unknown = JSON.parse(text);
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v).filter(([k, x]) => (k !== "name" && k !== "mime") || typeof x === "string"));
}

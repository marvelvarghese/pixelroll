// Hashes whose state can be saved and taken up again (large-uploads design §1).
// A large upload arrives in many requests, and reading one back takes several
// alarms; no hash object lives that long, and the platform's own cannot be
// saved. Plain arithmetic, no imports: the browser client uses it as well.

export type SavableKind = "md5" | "sha1" | "sha256" | "content_hash" | "quickxor";

export interface SavableHasher {
  update(bytes: Uint8Array): void;
  /** Hex, or base64 for quickxor. Does not end the hash. */
  digest(): string;
  /** Text that `restoreHasher` goes on from. */
  save(): string;
}

const hex = (b: Uint8Array): string => {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
};
const unhex = (s: string): Uint8Array => {
  const b = new Uint8Array(s.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return b;
};

/** Mixes whole 64-byte blocks of `b`, from `at` to `end`, into `h`. */
type Compress = (h: Int32Array, b: Uint8Array, at: number, end: number) => void;

interface Family {
  start: readonly number[];
  compress: Compress;
  /** MD5 counts and writes its words the other way round. */
  little: boolean;
}

const W = new Int32Array(80);
const W64 = new Int32Array(64);

const SHA1: Family = {
  start: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0],
  little: false,
  // Five steps a turn, so that the five words never have to be moved along.
  compress(h, b, at, end) {
    const w = W;
    let a = h[0]!, x = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!;
    for (; at < end; at += 64) {
      for (let i = 0, p = at; i < 16; i++, p += 4) w[i] = (b[p]! << 24) | (b[p + 1]! << 16) | (b[p + 2]! << 8) | b[p + 3]!;
      for (let i = 16; i < 80; i++) {
        const y = w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!;
        w[i] = (y << 1) | (y >>> 31);
      }
      const [a0, x0, c0, d0, e0] = [a, x, c, d, e];
      let i = 0;
      for (; i < 20; i += 5) {
        e = (e + ((a << 5) | (a >>> 27)) + ((x & c) | (~x & d)) + w[i]! + 0x5a827999) | 0;
        x = (x << 30) | (x >>> 2);
        d = (d + ((e << 5) | (e >>> 27)) + ((a & x) | (~a & c)) + w[i + 1]! + 0x5a827999) | 0;
        a = (a << 30) | (a >>> 2);
        c = (c + ((d << 5) | (d >>> 27)) + ((e & a) | (~e & x)) + w[i + 2]! + 0x5a827999) | 0;
        e = (e << 30) | (e >>> 2);
        x = (x + ((c << 5) | (c >>> 27)) + ((d & e) | (~d & a)) + w[i + 3]! + 0x5a827999) | 0;
        d = (d << 30) | (d >>> 2);
        a = (a + ((x << 5) | (x >>> 27)) + ((c & d) | (~c & e)) + w[i + 4]! + 0x5a827999) | 0;
        c = (c << 30) | (c >>> 2);
      }
      for (; i < 40; i += 5) {
        e = (e + ((a << 5) | (a >>> 27)) + (x ^ c ^ d) + w[i]! + 0x6ed9eba1) | 0;
        x = (x << 30) | (x >>> 2);
        d = (d + ((e << 5) | (e >>> 27)) + (a ^ x ^ c) + w[i + 1]! + 0x6ed9eba1) | 0;
        a = (a << 30) | (a >>> 2);
        c = (c + ((d << 5) | (d >>> 27)) + (e ^ a ^ x) + w[i + 2]! + 0x6ed9eba1) | 0;
        e = (e << 30) | (e >>> 2);
        x = (x + ((c << 5) | (c >>> 27)) + (d ^ e ^ a) + w[i + 3]! + 0x6ed9eba1) | 0;
        d = (d << 30) | (d >>> 2);
        a = (a + ((x << 5) | (x >>> 27)) + (c ^ d ^ e) + w[i + 4]! + 0x6ed9eba1) | 0;
        c = (c << 30) | (c >>> 2);
      }
      for (; i < 60; i += 5) {
        e = (e + ((a << 5) | (a >>> 27)) + ((x & c) | (x & d) | (c & d)) + w[i]! - 0x70e44324) | 0;
        x = (x << 30) | (x >>> 2);
        d = (d + ((e << 5) | (e >>> 27)) + ((a & x) | (a & c) | (x & c)) + w[i + 1]! - 0x70e44324) | 0;
        a = (a << 30) | (a >>> 2);
        c = (c + ((d << 5) | (d >>> 27)) + ((e & a) | (e & x) | (a & x)) + w[i + 2]! - 0x70e44324) | 0;
        e = (e << 30) | (e >>> 2);
        x = (x + ((c << 5) | (c >>> 27)) + ((d & e) | (d & a) | (e & a)) + w[i + 3]! - 0x70e44324) | 0;
        d = (d << 30) | (d >>> 2);
        a = (a + ((x << 5) | (x >>> 27)) + ((c & d) | (c & e) | (d & e)) + w[i + 4]! - 0x70e44324) | 0;
        c = (c << 30) | (c >>> 2);
      }
      for (; i < 80; i += 5) {
        e = (e + ((a << 5) | (a >>> 27)) + (x ^ c ^ d) + w[i]! - 0x359d3e2a) | 0;
        x = (x << 30) | (x >>> 2);
        d = (d + ((e << 5) | (e >>> 27)) + (a ^ x ^ c) + w[i + 1]! - 0x359d3e2a) | 0;
        a = (a << 30) | (a >>> 2);
        c = (c + ((d << 5) | (d >>> 27)) + (e ^ a ^ x) + w[i + 2]! - 0x359d3e2a) | 0;
        e = (e << 30) | (e >>> 2);
        x = (x + ((c << 5) | (c >>> 27)) + (d ^ e ^ a) + w[i + 3]! - 0x359d3e2a) | 0;
        d = (d << 30) | (d >>> 2);
        a = (a + ((x << 5) | (x >>> 27)) + (c ^ d ^ e) + w[i + 4]! - 0x359d3e2a) | 0;
        c = (c << 30) | (c >>> 2);
      }
      a = (a + a0) | 0;
      x = (x + x0) | 0;
      c = (c + c0) | 0;
      d = (d + d0) | 0;
      e = (e + e0) | 0;
    }
    h.set([a, x, c, d, e]);
  },
};

/** The first 32 bits of the fractions of a root of the first primes (FIPS 180-4 §4.2.2, §5.3.3). */
function fractions(count: number, root: (n: number) => number): Int32Array {
  const out = new Int32Array(count);
  for (let n = 2, i = 0; i < count; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (prime) {
      const r = root(n);
      out[i++] = ((r - Math.floor(r)) * 2 ** 32) | 0;
    }
  }
  return out;
}
const K256 = fractions(64, Math.cbrt);

const SHA256: Family = {
  start: [...fractions(8, Math.sqrt)],
  little: false,
  compress(h, b, at, end) {
    for (; at < end; at += 64) {
      for (let i = 0, p = at; i < 16; i++, p += 4) W64[i] = (b[p]! << 24) | (b[p + 1]! << 16) | (b[p + 2]! << 8) | b[p + 3]!;
      for (let i = 16; i < 64; i++) {
        const x = W64[i - 15]!, y = W64[i - 2]!;
        const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W64[i] = (W64[i - 16]! + s0 + W64[i - 7]! + s1) | 0;
      }
      let a = h[0]!, b1 = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, k = h[7]!;
      for (let i = 0; i < 64; i++) {
        const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const t1 = (k + s1 + ((e & f) ^ (~e & g)) + K256[i]! + W64[i]!) | 0;
        const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const t2 = (s0 + ((a & b1) ^ (a & c) ^ (b1 & c))) | 0;
        k = g;
        g = f;
        f = e;
        e = (d + t1) | 0;
        d = c;
        c = b1;
        b1 = a;
        a = (t1 + t2) | 0;
      }
      h[0] = (h[0]! + a) | 0;
      h[1] = (h[1]! + b1) | 0;
      h[2] = (h[2]! + c) | 0;
      h[3] = (h[3]! + d) | 0;
      h[4] = (h[4]! + e) | 0;
      h[5] = (h[5]! + f) | 0;
      h[6] = (h[6]! + g) | 0;
      h[7] = (h[7]! + k) | 0;
    }
  },
};

/** RFC 1321 §3.4. */
const T_MD5 = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
const TURN = Uint8Array.from([7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]);

const MD5: Family = {
  start: SHA1.start.slice(0, 4),
  little: true,
  compress(h, b, at, end) {
    for (; at < end; at += 64) {
      for (let i = 0, p = at; i < 16; i++, p += 4) W[i] = b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24);
      let a = h[0]!, b1 = h[1]!, c = h[2]!, d = h[3]!;
      for (let i = 0; i < 64; i++) {
        const q = i >> 4;
        const f = q === 0 ? (b1 & c) | (~b1 & d) : q === 1 ? (d & b1) | (~d & c) : q === 2 ? b1 ^ c ^ d : c ^ (b1 | ~d);
        const g = q === 0 ? i : q === 1 ? (5 * i + 1) & 15 : q === 2 ? (3 * i + 5) & 15 : (7 * i) & 15;
        const x = (a + f + T_MD5[i]! + W[g]!) | 0;
        const r = TURN[q * 4 + (i & 3)]!;
        a = d;
        d = c;
        c = b1;
        b1 = (b1 + ((x << r) | (x >>> (32 - r)))) | 0;
      }
      h[0] = (h[0]! + a) | 0;
      h[1] = (h[1]! + b1) | 0;
      h[2] = (h[2]! + c) | 0;
      h[3] = (h[3]! + d) | 0;
    }
  },
};

class BlockHash implements SavableHasher {
  private h: Int32Array;
  private readonly rest = new Uint8Array(64);
  private filled = 0;
  private length = 0;

  constructor(
    private readonly family: Family,
    saved?: string,
  ) {
    this.h = Int32Array.from(family.start);
    if (saved === undefined) return;
    const [length, words, rest] = saved.split(":");
    this.length = Number(length);
    this.filled = this.length % 64;
    const w = unhex(words ?? "");
    const r = unhex(rest ?? "");
    if (!Number.isSafeInteger(this.length) || w.length !== this.h.length * 4 || r.length !== this.filled) throw new RangeError("not a saved hash of this kind");
    this.h = Int32Array.from(this.h, (_, i) => new DataView(w.buffer).getInt32(i * 4));
    this.rest.set(r);
  }

  update(b: Uint8Array): void {
    this.length += b.byteLength;
    let at = 0;
    if (this.filled) {
      at = Math.min(64 - this.filled, b.byteLength);
      this.rest.set(b.subarray(0, at), this.filled);
      this.filled += at;
      if (this.filled < 64) return;
      this.family.compress(this.h, this.rest, 0, 64);
      this.filled = 0;
    }
    const end = at + Math.floor((b.byteLength - at) / 64) * 64;
    this.family.compress(this.h, b, at, end);
    this.rest.set(b.subarray(end));
    this.filled = b.byteLength - end;
  }

  bytes(): Uint8Array {
    const { little } = this.family;
    const h = Int32Array.from(this.h);
    const tail = new Uint8Array(this.filled < 56 ? 64 : 128);
    tail.set(this.rest.subarray(0, this.filled));
    tail[this.filled] = 0x80;
    const v = new DataView(tail.buffer);
    const [low, high] = [(this.length * 8) % 2 ** 32, Math.floor(this.length / 2 ** 29)];
    v.setUint32(tail.length - 8, little ? low : high, little);
    v.setUint32(tail.length - 4, little ? high : low, little);
    this.family.compress(h, tail, 0, tail.length);
    const out = new Uint8Array(h.length * 4);
    h.forEach((x, i) => new DataView(out.buffer).setInt32(i * 4, x, little));
    return out;
  }

  digest(): string {
    return hex(this.bytes());
  }

  save(): string {
    const w = new Uint8Array(this.h.length * 4);
    this.h.forEach((x, i) => new DataView(w.buffer).setInt32(i * 4, x));
    return `${this.length}:${hex(w)}:${hex(this.rest.subarray(0, this.filled))}`;
  }
}

const DROPBOX_BLOCK = 4 * 1024 * 1024;

/** Dropbox `content_hash`: SHA-256 over the SHA-256 of each 4 MiB block. */
class ContentHash implements SavableHasher {
  private outer: BlockHash;
  private block: BlockHash;
  private filled = 0;

  constructor(saved?: string) {
    const [filled, outer, block] = saved?.split("|") ?? [];
    this.outer = new BlockHash(SHA256, outer);
    this.block = new BlockHash(SHA256, block);
    this.filled = Number(filled ?? 0);
  }

  update(b: Uint8Array): void {
    for (let at = 0; at < b.byteLength; ) {
      const n = Math.min(DROPBOX_BLOCK - this.filled, b.byteLength - at);
      this.block.update(b.subarray(at, at + n));
      this.filled += n;
      at += n;
      if (this.filled === DROPBOX_BLOCK) {
        this.outer.update(this.block.bytes());
        this.block = new BlockHash(SHA256);
        this.filled = 0;
      }
    }
  }

  digest(): string {
    if (!this.filled) return this.outer.digest();
    const outer = new BlockHash(SHA256, this.outer.save());
    outer.update(this.block.bytes());
    return outer.digest();
  }

  save(): string {
    return `${this.filled}|${this.outer.save()}|${this.block.save()}`;
  }
}

/** OneDrive `quickXorHash`; see hash.ts for how it folds. */
class QuickXor implements SavableHasher {
  private readonly cycle = new Uint8Array(160);
  private length = 0;

  constructor(saved?: string) {
    if (saved === undefined) return;
    const [length, cycle] = saved.split(":");
    this.length = Number(length);
    this.cycle.set(unhex(cycle ?? ""));
  }

  update(b: Uint8Array): void {
    let p = this.length % 160;
    for (let i = 0; i < b.byteLength; i++) {
      this.cycle[p]! ^= b[i]!;
      if (++p === 160) p = 0;
    }
    this.length += b.byteLength;
  }

  digest(): string {
    const out = new Uint8Array(20);
    for (let i = 0; i < 160; i++) {
      const bit = (i * 11) % 160;
      const shifted = this.cycle[i]! << (bit & 7);
      out[bit >> 3]! ^= shifted & 0xff;
      out[((bit >> 3) + 1) % 20]! ^= shifted >> 8;
    }
    for (let i = 12, n = this.length; i < 20; i++, n = Math.floor(n / 256)) out[i]! ^= n % 256;
    return btoa(String.fromCharCode(...out));
  }

  save(): string {
    return `${this.length}:${hex(this.cycle)}`;
  }
}

function make(kind: SavableKind, saved?: string): SavableHasher {
  switch (kind) {
    case "md5":
      return new BlockHash(MD5, saved);
    case "sha1":
      return new BlockHash(SHA1, saved);
    case "sha256":
      return new BlockHash(SHA256, saved);
    case "content_hash":
      return new ContentHash(saved);
    case "quickxor":
      return new QuickXor(saved);
  }
}

export const savableHasher = (kind: SavableKind): SavableHasher => make(kind);
export const restoreHasher = (kind: SavableKind, saved: string): SavableHasher => make(kind, saved);

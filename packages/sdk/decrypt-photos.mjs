#!/usr/bin/env node
// Reads the photos of an encrypted library with nothing but its recovery key:
// without PixelRoll, its servers or an account. Download everything in PixelRoll's
// folder from each service it is on, `.photos/` too, into one folder, and:
//
//   node decrypt-photos.mjs <folder> <output folder>
//
// Photos kept in pieces (`.photos/shards/`) are put together first, from the
// pieces of every service. Thumbnails are passed over.
//
// It asks for the recovery key. Needs only Node. The format is described in
// src/photo-encryption.ts; this is written from that and shares no code with it.
import { createDecipheriv, createHash, hkdfSync } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";

const [, , from, to] = process.argv;
if (!from || !to) {
  console.error("usage: node decrypt-photos.mjs <folder with encrypted photos> <output folder>");
  process.exit(2);
}

const ask = createInterface({ input: process.stdin, output: process.stderr });
const typed = await ask.question("Recovery key: ");
ask.close();

const digits = [...typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1")].map((c) => "0123456789ABCDEFGHJKMNPQRSTVWXYZ".indexOf(c));
const bits = digits.map((d) => d.toString(2).padStart(5, "0")).join("");
const code = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
if (digits.includes(-1) || code.length !== 37 || code[0] !== 1 || !createHash("sha256").update(code.subarray(0, 33)).digest().subarray(0, 4).equals(code.subarray(33))) {
  console.error("That is not a recovery key; compare it letter by letter with the printed one.");
  process.exit(1);
}
const library = code.subarray(1, 33);
const make = (info, n) => Buffer.from(hkdfSync("sha256", library, Buffer.alloc(0), info, n));
const keyId = make("pixelroll library key id", 8);
const filesKey = make("pixelroll files", 32);

function decrypt(b) {
  if (b.length < 96 || b.toString("latin1", 0, 8) !== "PXENC001") return null;
  if (!b.subarray(32, 40).equals(keyId)) throw new Error("belongs to another library");
  const header = b.subarray(0, 40);
  const key = Buffer.from(hkdfSync("sha256", filesKey, b.subarray(41, 73), header, 32));
  const out = [];
  const end = b.length;
  for (let i = 0, at = 80, stop = Math.min(end, 40 + 1048576); ; i++) {
    const last = stop === end;
    const nonce = Buffer.alloc(12);
    b.copy(nonce, 0, 73, 80);
    nonce.writeUInt32BE(i, 7);
    nonce[11] = last ? 1 : 0;
    const d = createDecipheriv("aes-256-gcm", key, nonce);
    d.setAuthTag(b.subarray(stop - 16, stop));
    out.push(d.update(b.subarray(at, stop - 16)));
    d.final();
    if (last) return { part: b[8], bytes: Buffer.concat(out) };
    at = stop;
    stop = Math.min(end, stop + 1048576);
  }
}

/** The name it gets, from its first bytes: its own name is known only to PixelRoll's database. */
function extension(b) {
  const box = b.toString("latin1", 4, 12);
  if (b[0] === 0xff && b[1] === 0xd8) return ".jpg";
  if (b.toString("latin1", 1, 4) === "PNG") return ".png";
  if (b.toString("latin1", 0, 4) === "RIFF") return ".webp";
  if (/^ftyp(heic|heix|mif1|msf1)/.test(box)) return ".heic";
  if (box.startsWith("ftypavif")) return ".avif";
  if (box.startsWith("ftypqt")) return ".mov";
  if (box.startsWith("ftyp")) return ".mp4";
  return ".bin";
}

// Multiplication in GF(256) with x^8+x^4+x^3+x^2+1, the long way.
const mul = (a, b) => {
  let r = 0;
  for (; b; b >>= 1) {
    if (b & 1) r ^= a;
    a = a & 0x80 ? (a << 1) ^ 0x11d : a << 1;
  }
  return r;
};
const inv = (a) => {
  for (let b = 1; b < 256; b++) if (mul(a, b) === 1) return b;
  throw new Error("0 has no inverse");
};

/** The file that some of its shards came from (the format is in storage-adapters, src/shards.ts); null when these are damaged. */
function putTogether(k, size, want, shards) {
  const have = [...shards.keys()].sort((a, b) => a - b).slice(0, k);
  const rows = have.map((i) => Array.from({ length: k }, (_, j) => (i < k ? Number(i === j) : inv(i ^ j))));
  const data = have.map((i) => Buffer.from(shards.get(i)));
  for (let c = 0; c < k; c++) {
    const p = rows.findIndex((r, i) => i >= c && r[c]);
    [rows[c], rows[p]] = [rows[p], rows[c]];
    [data[c], data[p]] = [data[p], data[c]];
    const f = inv(rows[c][c]);
    const byF = Uint8Array.from({ length: 256 }, (_, x) => mul(x, f));
    rows[c] = rows[c].map((x) => mul(x, f));
    if (f !== 1) data[c] = data[c].map((x) => byF[x]);
    for (let i = 0; i < k; i++) {
      const g = rows[i][c];
      if (i === c || !g) continue;
      const byG = Uint8Array.from({ length: 256 }, (_, x) => mul(x, g));
      rows[i] = rows[i].map((x, n) => x ^ mul(g, rows[c][n]));
      for (let n = 0; n < data[i].length; n++) data[i][n] ^= byG[data[c][n]];
    }
  }
  const file = Buffer.concat(data).subarray(0, size);
  return createHash("sha256").update(file).digest("hex") === want ? file : null;
}

mkdirSync(to, { recursive: true });
let done = 0;
let bad = 0;
/** By the SHA-256 of the file they are of: how it was cut, and where each shard is. */
const cut = new Map();
const seen = new Set();
const save = (sealed, name) => {
  const photo = decrypt(sealed);
  if (!photo || photo.part !== 1) return;
  // The same photo from two services is one photo.
  const id = createHash("sha256").update(sealed).digest("hex");
  if (seen.has(id)) return;
  writeFileSync(join(to, name + extension(photo.bytes)), photo.bytes, { flag: "wx" });
  seen.add(id);
  done++;
};
const failed = (what, err) => {
  bad++;
  console.error(`${what}: ${err.code === "EEXIST" ? "a file of that name is there already" : (err.message ?? err)}`);
};
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      walk(path);
      continue;
    }
    try {
      const b = readFileSync(path);
      if (b.length >= 128 && b.toString("latin1", 0, 8) === "PXSHARD1" && createHash("sha256").update(b.subarray(0, 96)).digest().equals(b.subarray(96, 128))) {
        const file = b.toString("hex", 20, 52);
        const of = cut.get(file) ?? { k: b[8], m: b[9], size: Number(b.readBigUInt64BE(12)), name: basename(dir), at: new Map() };
        of.at.set(b[10], [...(of.at.get(b[10]) ?? []), path]);
        cut.set(file, of);
      } else save(b, basename(name).replace(/\.pxe$/, ""));
    } catch (err) {
      failed(path, err);
    }
  }
};
walk(from);
for (const [sha, { k, m, size, name, at }] of cut) {
  if (seen.has(sha)) continue;
  try {
    if (at.size < k) throw new Error(`was cut into ${k + m} pieces and needs ${k} of them; there are ${at.size}. Download those of the other services too`);
    const shards = new Map([...at].map(([i, paths]) => [i, readFileSync(paths[0]).subarray(128)]));
    let file = putTogether(k, size, sha, shards);
    // A damaged piece: each is left out in turn, while there are more than are needed.
    for (const i of shards.size > k ? [...shards.keys()] : []) file ??= putTogether(k, size, sha, new Map([...shards].filter(([x]) => x !== i)));
    if (!file) throw new Error("too many of its pieces are damaged");
    save(file, name);
  } catch (err) {
    failed(name, err);
  }
}
console.log(`${done} ${done === 1 ? "photo" : "photos"} decrypted${bad ? `, ${bad} not` : ""}.`);
if (!done && !bad) console.error("There are no photos of this library in that folder. Is everything in PixelRoll's folder there, `.photos/` too?");
process.exit(bad || !done ? 1 : 0);

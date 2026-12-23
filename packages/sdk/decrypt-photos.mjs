#!/usr/bin/env node
// Reads the photos of an encrypted library with nothing but its recovery key:
// without PixelRoll, its servers or an account. Download the files from your own
// storage (all but `.photos/`, which holds thumbnails) and:
//
//   node decrypt-photos.mjs <folder> <output folder>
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

mkdirSync(to, { recursive: true });
let done = 0;
let bad = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      walk(path);
      continue;
    }
    try {
      const photo = decrypt(readFileSync(path));
      if (!photo || photo.part !== 1) continue;
      writeFileSync(join(to, basename(name).replace(/\.pxe$/, "") + extension(photo.bytes)), photo.bytes, { flag: "wx" });
      done++;
    } catch (err) {
      bad++;
      console.error(`${path}: ${err.code === "EEXIST" ? "a file of that name is there already" : (err.message ?? err)}`);
    }
  }
};
walk(from);
console.log(`${done} ${done === 1 ? "photo" : "photos"} decrypted${bad ? `, ${bad} not` : ""}.`);
process.exit(bad ? 1 : 0);

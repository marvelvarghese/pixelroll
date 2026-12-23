#!/usr/bin/env node
// Puts a photo together again from its shards, without PixelRoll: download any k
// of them (they are in `.photos/shards/`, or `.photos/trash/`, on each service)
// into one folder, and:
//
//   node join-shards.mjs <folder> <output file>
//
// Needs only Node. What a shard is, is described in src/shards.ts; this is
// written from that description and shares no code with it.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [, , folder, output] = process.argv;
if (!folder || !output) {
  console.error("usage: node join-shards.mjs <folder with shards> <output file>");
  process.exit(2);
}
const sha = (b) => createHash("sha256").update(b).digest("hex");

const files = new Map();
for (const name of readdirSync(folder)) {
  let b;
  try {
    b = readFileSync(join(folder, name));
  } catch {
    continue; // a folder
  }
  if (b.length < 128 || b.toString("latin1", 0, 8) !== "PXSHARD1" || sha(b.subarray(0, 96)) !== b.toString("hex", 96, 128)) continue;
  const file = b.toString("hex", 20, 52);
  const group = files.get(file) ?? { k: b[8], m: b[9], size: Number(b.readBigUInt64BE(12)), shards: new Map() };
  group.shards.set(b[10], b.subarray(128));
  files.set(file, group);
}
if (files.size !== 1) {
  console.error(files.size ? `There are shards of ${files.size} different files here; put those of one in a folder of their own.` : "There are no shards here.");
  process.exit(1);
}
const [[want, { k, m, size, shards }]] = files;
if (shards.size < k) {
  console.error(`This file was cut into ${k + m} shards and needs ${k} of them; there are ${shards.size}.`);
  process.exit(1);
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

// Each shard is one equation in the k data shards; solve them.
const have = [...shards.keys()].sort((a, b) => a - b).slice(0, k);
const rows = have.map((i) => Array.from({ length: k }, (_, j) => (i < k ? Number(i === j) : inv(i ^ j))));
const data = have.map((i) => Buffer.from(shards.get(i)));
const addTimes = (to, from, f) => {
  if (f === 0) return;
  const table = Uint8Array.from({ length: 256 }, (_, x) => mul(x, f));
  for (let i = 0; i < to.length; i++) to[i] ^= table[from[i]];
};
for (let c = 0; c < k; c++) {
  const p = rows.findIndex((r, i) => i >= c && r[c]);
  [rows[c], rows[p]] = [rows[p], rows[c]];
  [data[c], data[p]] = [data[p], data[c]];
  const f = inv(rows[c][c]);
  rows[c] = rows[c].map((x) => mul(x, f));
  data[c] = data[c].map((x) => x && mul(x, f));
  for (let i = 0; i < k; i++) {
    const g = rows[i][c];
    if (i === c || !g) continue;
    rows[i] = rows[i].map((x, j) => x ^ mul(g, rows[c][j]));
    addTimes(data[i], data[c], g);
  }
}
const file = Buffer.concat(data).subarray(0, size);
if (sha(file) !== want) {
  console.error("One of these shards is damaged. Try again with others, or with one fewer of them at a time.");
  process.exit(1);
}
writeFileSync(output, file, { flag: "wx" });
console.log(`${output}: ${size} bytes, and its SHA-256 is right.`);

#!/usr/bin/env node
// What the main thread does in the slowest frames, from a trace that device.mjs
// made (TRACE=wall.trace … device.mjs wall) with an app whose names were kept
// (./gradlew :app:assembleBench -PreadableNames):
//
//   node scripts/slow.mjs wall.trace [how many methods] [only names with this in them]
//
// The format is Android's method trace, version 3 and before: names as text, then
// records of who was entered and left, and when.

import { readFileSync } from "node:fs";

const [file, top = "45", only = ""] = process.argv.slice(2);
const b = readFileSync(file);
const end = b.indexOf("*end\n") + 5;
const text = b.toString("utf8", 0, end);
const names = new Map([...text.slice(text.indexOf("*methods\n") + 9).matchAll(/^0x([0-9a-f]+)\t([^\t]*)\t([^\t]*)/gm)].map((m) => [parseInt(m[1], 16), `${m[2].replaceAll("/", ".")}.${m[3]}`]));
const main = Number(/^\*threads\n(?:.*\n)*?(\d+)\tmain$/m.exec(text)[1]);
if (b.toString("latin1", end, end + 4) !== "SLOW") throw new Error("Not a method trace");
const version = b.readUInt16LE(end + 4);
const size = version >= 3 ? b.readUInt16LE(end + 16) : version === 2 ? 10 : 9;

const frames = [];
let stack = [];
let frame = null;
for (let p = end + b.readUInt16LE(end + 6); p + size <= b.length; p += size) {
  if (b.readUInt16LE(p) !== main) continue;
  const word = b.readUInt32LE(p + 2);
  const name = names.get((word & ~3) >>> 0) ?? "?";
  // The thread's own time where it is there: another process that ran meanwhile is not the app's.
  const at = b.readUInt32LE(p + 6);
  if ((word & 3) === 0) {
    stack.push({ name, at });
    if (!frame && name === "android.view.Choreographer.doFrame") frame = { from: at, depth: stack.length, by: new Map() };
  } else {
    const e = stack.pop();
    if (!e || !frame) continue;
    // Once for a method that calls itself.
    if (!stack.some((x) => x.name === e.name)) frame.by.set(e.name, (frame.by.get(e.name) ?? 0) + at - e.at);
    if (stack.length < frame.depth) { frames.push({ took: at - frame.from, by: frame.by }); frame = null; }
  }
}
frames.sort((x, y) => y.took - x.took);
const slow = frames.slice(0, Math.max(1, Math.ceil(frames.length * 0.15)));
const all = slow.reduce((n, f) => n + f.took, 0);
const by = new Map();
for (const f of slow) for (const [k, v] of f.by) by.set(k, (by.get(k) ?? 0) + v);
console.log(`${frames.length} frames; the slowest ${slow.length}: ${slow.map((f) => (f.took / 1000).toFixed(0)).slice(0, 12).join(", ")} ms …; median ${(frames[frames.length >> 1].took / 1000).toFixed(1)} ms`);
for (const [k, v] of [...by].filter(([k]) => k.includes(only)).sort((x, y) => y[1] - x[1]).slice(0, Number(top))) console.log(`${((100 * v) / all).toFixed(1).padStart(5)} %  ${k}`);

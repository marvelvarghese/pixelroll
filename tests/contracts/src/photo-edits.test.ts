// The meaning of an edit, and the samples that the two apps and the website are
// tested with. After a change to the format: WRITE_SAMPLES=1 pnpm test photo-edits.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  autoAdjust, croppedSize, editedColour, fitCrop, isNewerPhotoEdit, isNoPhotoEdit, NO_PHOTO_EDIT, PHOTO_ADJUSTMENTS, PHOTO_LOOKS, readPhotoEdit, sourceOf, turnedSize, vignetteAt, writePhotoEdit,
  type PhotoCrop, type PhotoEdit, type Rgb,
} from "@saas/contracts/photo-edits";

const file = resolve(process.cwd(), "../../packages/contracts/photo-edits/samples.json");
const land = { width: 4000, height: 3000 };
const tall = { width: 3000, height: 4000 };
const round = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;
const rounded = (v: unknown): unknown =>
  typeof v === "number" ? round(v) : Array.isArray(v) ? v.map(rounded) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rounded(x)])) : v;

const written: [string, unknown, typeof land][] = [
  ["nothing", { version: 1 }, land],
  ["all of it", { version: 1, adjust: { brightness: 12, warmth: -40, sharpness: 30 }, look: { name: "lateSun", strength: 60 }, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6, quarters: 1, mirror: true, degrees: -3.5 } }, land],
  ["over the limits", { version: 1, adjust: { brightness: 400, sharpness: -5, contrast: "much", tint: null }, look: { name: "clear", strength: 900 }, crop: { x: 0.9, y: -1, width: 0.5, height: 7, quarters: -1, degrees: 80 } }, land],
  ["a look without a strength", { version: 1, look: { name: "soft" } }, land],
  ["a look of no strength", { version: 1, look: { name: "soft", strength: 0 } }, land],
  ["a crop that crops nothing", { version: 1, crop: { x: 0, width: 1 } }, land],
  ["from a newer version", { version: 3, adjust: { clarity: 20, contrast: 5 }, look: { name: "noir" }, drawing: [1, 2] }, land],
  ["an iPhone's from before: sliders", { light: 35, contrast: -10, colour: 100, warmth: 0, look: "Original", turn: 0, ratio: 0 }, land],
  ["an iPhone's from before: a look", { light: 0, contrast: 0, colour: 0, warmth: 0, look: "Late sun", turn: 0, ratio: 0 }, tall],
  ["an iPhone's from before: a square", { light: 0, contrast: 0, colour: 0, warmth: 0, look: "Original", turn: 0, ratio: 1 }, land],
  ["an iPhone's from before: 16:9 of an upright photo, straightened", { light: 0, contrast: 0, colour: 0, warmth: 12, look: "Black and white", turn: 7, ratio: 16 / 9 }, tall],
  ["an iPhone's from before: straightened", { light: 0, contrast: 0, colour: 0, warmth: 0, look: "Original", turn: -30, ratio: 0 }, land],
  ["no edit", { hello: 1 }, land],
  ["no object", [1], land],
  ["no version", { version: "1", adjust: { contrast: 5 } }, land],
];
const crops: PhotoCrop[] = [
  { x: 0, y: 0, width: 1, height: 1, quarters: 1, mirror: false, degrees: 0 },
  { x: 0, y: 0, width: 1, height: 1, quarters: 2, mirror: true, degrees: 0 },
  { x: 0.25, y: 0.1, width: 0.5, height: 0.5, quarters: 3, mirror: false, degrees: 0 },
  { x: 0.2, y: 0.3, width: 0.4, height: 0.25, quarters: 0, mirror: true, degrees: 12 },
  { x: 0.2, y: 0.3, width: 0.4, height: 0.25, quarters: 1, mirror: true, degrees: -31 },
];
const loose: PhotoCrop[] = [
  { x: 0, y: 0, width: 1, height: 1, quarters: 0, mirror: false, degrees: 10 },
  { x: 0, y: 0, width: 1, height: 1, quarters: 1, mirror: false, degrees: -45 },
  { x: 0.6, y: 0.6, width: 0.4, height: 0.4, quarters: 0, mirror: false, degrees: 20 },
  { x: 0.3, y: 0.3, width: 0.2, height: 0.2, quarters: 0, mirror: false, degrees: 20 },
];
const colours: Rgb[] = [[0, 0, 0], [1, 1, 1], [0.5, 0.5, 0.5], [0.8, 0.55, 0.45], [0.05, 0.12, 0.2], [0.95, 0.9, 0.3], [0.1, 0.6, 0.25]];
const edit = (adjust: Record<string, number>, look: PhotoEdit["look"] = null): PhotoEdit => ({ ...NO_PHOTO_EDIT, adjust, look });
const tones: PhotoEdit[] = [
  ...(["brightness", "contrast", "highlights", "shadows", "blackPoint", "saturation", "vibrance", "warmth", "tint"] as const).flatMap((k) => [edit({ [k]: -70 }), edit({ [k]: 55 })]),
  edit({ brightness: 60, highlights: -80, contrast: 20, warmth: 15, vibrance: 30 }),
  ...Object.keys(PHOTO_LOOKS).map((name) => edit({}, { name, strength: 100 })),
  edit({ brightness: 25, tint: -20 }, { name: "petrol", strength: 40 }),
  edit({ clarity: 50 }, { name: "noir", strength: 100 }),
];
const bell = (mid: number, wide: number): number[] => Array.from({ length: 256 }, (_, i) => Math.round(1000 * Math.exp(-(((i - mid) / wide) ** 2))));
const lights = [bell(128, 60), bell(60, 25), bell(215, 30), bell(120, 18), Array.from({ length: 256 }, (_, i) => (i < 20 || i > 250 ? 900 : 100)), new Array<number>(256).fill(0)];

const samples = {
  "//": "Made by tests/contracts/src/photo-edits.test.ts from packages/contracts/src/photo-edits.ts. Numbers may differ by 0.0005.",
  read: written.map(([name, from, size]) => ({ name, from, size, to: readPhotoEdit(from, size) })),
  shape: crops.flatMap((crop) => [land, tall].map((size) => ({ size, crop, out: croppedSize(size, crop), points: [[0, 0], [1, 0], [0.5, 0.5], [0.25, 0.9]].map(([u, v]) => ({ u, v, from: sourceOf(size, crop, u!, v!) })) }))),
  fit: loose.map((crop) => ({ size: land, crop, to: fitCrop(land, crop) })),
  colour: tones.map((e) => ({ edit: writePhotoEdit(e), colours: colours.map((from) => ({ from, to: editedColour(from, e) })) })),
  vignette: [[land, 100, 0, 0], [land, 50, 0.5, 0.5], [land, 50, 0.9, 0.5], [tall, 80, 0.2, 0.85]].map(([size, much, u, v]) => ({ size, much, u, v, to: vignetteAt(size as typeof land, much as number, u as number, v as number) })),
  auto: lights.map((l) => ({ lights: l, to: autoAdjust(l) })),
};

describe("contracts: an edit", () => {
  it("means the same as in the samples of the two apps", () => {
    const now = rounded(samples);
    if (process.env.WRITE_SAMPLES) writeFileSync(file, `${JSON.stringify(now, null, 1).replace(/\[\n\s+(-?[\d.e-]+(?:,\n\s+-?[\d.e-]+)*)\n\s+\]/g, (_, n: string) => `[${n.replace(/\s+/g, " ")}]`)}\n`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(JSON.stringify(now)));
  });

  it("is read again as it was written, and says nothing that is nothing", () => {
    for (const { from, size, to } of samples.read) {
      if (!to) continue;
      expect(readPhotoEdit(JSON.parse(JSON.stringify(writePhotoEdit(to))), size)).toEqual(to);
      expect(isNoPhotoEdit(to)).toBe(Object.keys(writePhotoEdit(to)).length === 1);
      expect(isNewerPhotoEdit(to)).toBe((from as { version?: number }).version === 3);
    }
  });

  it("keeps the part that an iPhone's old edit had, and none of it lies outside", () => {
    for (const { name, size, to } of samples.read.filter((r) => r.name.startsWith("an iPhone's") && r.to?.crop)) {
      const fitted = fitCrop(size, to!.crop!);
      expect([name, round(fitted.width), round(fitted.height)]).toEqual([name, round(to!.crop!.width), round(to!.crop!.height)]);
    }
    const square = croppedSize(land, samples.read.find((r) => r.name.endsWith("a square"))!.to!.crop);
    expect(square).toEqual({ width: 3000, height: 3000 });
  });

  it("a part that was brought in lies in the photo, at every angle", () => {
    for (let degrees = -45; degrees <= 45; degrees += 3)
      for (const quarters of [0, 1, 2, 3])
        for (const [x, y, w, h] of [[0, 0, 1, 1], [0.7, 0, 0.3, 0.3], [0, 0.5, 1, 0.5], [0.4, 0.4, 0.1, 0.1]] as const) {
          const c = fitCrop(tall, { x, y, width: w, height: h, quarters, mirror: degrees % 2 === 0, degrees });
          expect(c.width / c.height).toBeCloseTo(w / h, 6);
          for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
            const p = sourceOf(tall, c, u, v);
            for (const n of [p.x, p.y]) { expect(n).toBeGreaterThan(-1e-6); expect(n).toBeLessThan(1 + 1e-6); }
          }
        }
    expect(turnedSize(land, { ...crops[0]! })).toEqual(tall);
  });

  it("every slider goes one way only, and leaves alone what it is not about", () => {
    const grey = Array.from({ length: 101 }, (_, i) => i / 100);
    for (const name of Object.keys(PHOTO_ADJUSTMENTS))
      for (const v of [-100, -50, 50, 100]) {
        const line = grey.map((g) => editedColour([g, g, g], edit({ [name]: v })));
        // A lighter point never comes out darker: that would look like a negative.
        for (let i = 1; i < line.length; i++) for (const k of [0, 1, 2] as const) expect(line[i]![k]).toBeGreaterThanOrEqual(line[i - 1]![k] - 1e-9);
        if (name === "saturation" || name === "vibrance") for (const [i, c] of line.entries()) expect(c[1]).toBeCloseTo(grey[i]!, 9);
        if (name === "contrast" || name === "highlights" || name === "shadows") { expect(line[0]).toEqual([0, 0, 0]); expect(line[100]![0]).toBeCloseTo(1, 9); }
      }
    expect(editedColour([0.3, 0.6, 0.9], NO_PHOTO_EDIT)).toEqual([0.3, 0.6, 0.9]);
    const [r, g, b] = editedColour([0.3, 0.6, 0.9], edit({ saturation: -100 }));
    expect(r).toBeCloseTo(g, 9); expect(g).toBeCloseTo(b, 9);
  });

  it("Auto lights up a dark photo, holds back a light one, and leaves a good one nearly alone", () => {
    const [good, dark, light, flat, , none] = samples.auto.map((a) => a.to);
    expect(Math.abs(good!.brightness ?? 0)).toBeLessThan(8);
    expect(dark!.brightness).toBeGreaterThan(20);
    expect(light!.brightness).toBeLessThan(-10);
    expect(flat!.contrast).toBeGreaterThan(20);
    expect(none).toEqual({});
  });
});

import { NO_PHOTO_EDIT, sourceOf, type PhotoCrop } from "@saas/contracts/photo-edits";
import { aboutPicture, drawn, flipped, holdAt, inside, lightsOf, LOOKS, right, shaped, SLIDERS, stepOf, straightened, WHOLE, wayOf, withCrop, withSlider } from "@web-console-next/components/photos/editing";
import { PHOTO_ADJUSTMENTS, PHOTO_LOOKS } from "@saas/contracts/photo-edits";

const size = { width: 4000, height: 3000 };
const round = (c: PhotoCrop) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, typeof v === "number" ? Math.round(v * 1e4) / 1e4 : v]));

describe("the tools", () => {
  test("they have every slider and look of the format", () => {
    expect(SLIDERS.map(([k]) => k).sort()).toEqual(Object.keys(PHOTO_ADJUSTMENTS).sort());
    expect(LOOKS.flatMap(([k]) => (k ? [k] : [])).sort()).toEqual(Object.keys(PHOTO_LOOKS).sort());
  });
  test("what is set back is not written down", () => {
    const e = withSlider(withSlider(NO_PHOTO_EDIT, "contrast", 20), "warmth", -5);
    expect(e.adjust).toEqual({ contrast: 20, warmth: -5 });
    expect(withSlider(withSlider(e, "contrast", 0), "warmth", 0)).toEqual(NO_PHOTO_EDIT);
    expect(withCrop(withCrop(e, { ...WHOLE, quarters: 1 }), { ...WHOLE }).crop).toBeNull();
  });
});

describe("the part that stays", () => {
  test("four quarter turns and two mirrors are nothing, and what is seen turns to the right", () => {
    const c = { ...WHOLE, x: 0.1, y: 0.2, width: 0.3, height: 0.4, degrees: 5 };
    expect(round([1, 2, 3, 4].reduce(right, c))).toEqual(round(c));
    expect(round(flipped(flipped(c)))).toEqual(round(c));
    for (const from of [c, flipped(c)]) {
      // What was at the upper left is at the upper right.
      const [a, b] = [sourceOf(size, from, 0, 0), sourceOf(size, right(from), 1, 0)];
      if (from.degrees === 0) expect([b.x, b.y]).toEqual([a.x, a.y]);
    }
    const plain = { ...c, degrees: 0 };
    for (const from of [plain, flipped(plain)]) {
      const [a, b] = [sourceOf(size, from, 0, 0), sourceOf(size, right(from), 1, 0)];
      expect(b.x).toBeCloseTo(a.x);
      expect(b.y).toBeCloseTo(a.y);
    }
  });
  test("a shape is the largest there is, and upright for an upright photo", () => {
    expect(round(shaped(size, 1, WHOLE))).toEqual({ ...WHOLE, x: 0.125, width: 0.75 });
    expect(round(shaped(size, 16 / 9, WHOLE))).toEqual({ ...WHOLE, y: 0.125, height: 0.75 });
    expect(round(shaped(size, 16 / 9, { ...WHOLE, quarters: 1 }))).toEqual({ ...WHOLE, quarters: 1, x: 0.125, width: 0.75 });
    expect(shaped(size, 0, { ...WHOLE, x: 0.2, width: 0.1 })).toEqual(WHOLE);
  });
  test("a corner goes with the hand, not past the photo, and not to nothing", () => {
    expect(round(drawn(size, WHOLE, { x: -1, y: -1 }, 0.2, 0.1, null))).toEqual({ ...WHOLE, x: 0.2, y: 0.1, width: 0.8, height: 0.9 });
    expect(round(drawn(size, WHOLE, { x: 1, y: 0 }, 0.5, 0.5, null))).toEqual(WHOLE);
    expect(drawn(size, WHOLE, { x: 1, y: 0 }, -5, 0, null).width).toBeCloseTo(0.06);
    const square = shaped(size, 1, WHOLE);
    const smaller = drawn(size, square, { x: 1, y: 1 }, -0.375, 0, 1);
    expect((smaller.width * 4000) / (smaller.height * 3000)).toBeCloseTo(1);
    expect([smaller.x, smaller.y]).toEqual([0.125, 0]);
  });
  test("it is moved as far as there is photo, also when that lies at a slant", () => {
    expect(round(drawn(size, { ...WHOLE, width: 0.5, height: 0.5 }, { x: 0, y: 0 }, 0.9, 0.1, null))).toEqual({ ...WHOLE, x: 0.5, y: 0.1, width: 0.5, height: 0.5 });
    const slanted = straightened(size, { ...WHOLE, degrees: 10 });
    expect(inside(size, slanted)).toBe(true);
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, -1]] as const) expect(inside(size, drawn(size, { ...slanted, width: slanted.width / 2 }, { x: 0, y: 0 }, dx, dy, null))).toBe(true);
    expect(straightened(size, WHOLE)).toBe(WHOLE);
  });
  test("a hand takes the corner that is near, a side, or all of it", () => {
    const box = { left: 100, top: 100, width: 300, height: 200 };
    expect(holdAt(box, 95, 104)).toEqual({ x: -1, y: -1 });
    expect(holdAt(box, 405, 200)).toEqual({ x: 1, y: 0 });
    expect(holdAt(box, 250, 200)).toEqual({ x: 0, y: 0 });
    expect(holdAt(box, 250, 340)).toBeNull();
    // In a small one there is still a middle.
    expect(holdAt({ left: 0, top: 0, width: 30, height: 30 }, 15, 15)).toEqual({ x: 0, y: 0 });
  });
});

describe("the photo", () => {
  test("a way is what it is made from", () => {
    const w = wayOf((x, y) => ({ x: 2 * x - y + 3, y: 0.5 * y - 1 }));
    expect(w).toEqual([2, -1, 3, 0, 0.5, -1]);
  });
  test("its lightness is counted as the apps count it", () => {
    const n = lightsOf([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]);
    expect([n[255], n[0], n[54]]).toEqual([1, 1, 1]);
    expect(stepOf({ width: 8064, height: 6048 })).toBe(4);
    expect(stepOf({ width: 800, height: 600 })).toBe(1);
  });
  test("more colours and more light are read from the file", () => {
    const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    const plain = { wide: false, hdr: false };
    // A profile with one colour in it, after what comes before it in a file.
    const profile = (red: number) => {
      const b = new Uint8Array(220);
      const v = new DataView(b.buffer);
      b.set(bytes("before"), 0);
      b.set(bytes("acsp"), 10 + 36);
      v.setUint32(10 + 128, 1);
      b.set(bytes("rXYZ"), 10 + 132);
      v.setUint32(10 + 136, 160);
      v.setUint32(10 + 160 + 8, red * 65536);
      return b;
    };
    expect(aboutPicture(bytes("JFIF"))).toEqual(plain);
    expect(aboutPicture(profile(0.436))).toEqual(plain);
    expect(aboutPicture(profile(0.515))).toEqual({ wide: true, hdr: false });
    expect(aboutPicture(profile(0.515).slice(0, 150))).toEqual(plain);
    expect(aboutPicture(bytes("ftypavif colrnclx\0\x0c\0\x0d")).wide).toBe(true);
    expect(aboutPicture(bytes("ftypavif colrnclx\0\x01\0\x0d")).wide).toBe(false);
    expect(aboutPicture(bytes('hdrgm:Version="1.0"')).hdr).toBe(true);
  });
});

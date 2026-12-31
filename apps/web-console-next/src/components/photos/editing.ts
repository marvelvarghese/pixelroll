// What the page to edit a photo with reckons: which part of it stays, where it
// lies on the screen, what Auto goes by. No React and no graphics. What each
// number of an edit means is in packages/contracts/src/photo-edits.ts.

import { fitCrop, sourceOf, turnedSize, type PhotoAdjustment, type PhotoCrop, type PhotoEdit, type PhotoLook, type PhotoSize } from "@saas/contracts/photo-edits";

export const WHOLE: PhotoCrop = { x: 0, y: 0, width: 1, height: 1, quarters: 0, mirror: false, degrees: 0 };
/** No part that is chosen by hand is narrower than this. */
const NARROW = 0.06;

/** The apps' names, in their order. The first six are the ones for every day. */
export const SLIDERS: [PhotoAdjustment, string][] = [
  ["brightness", "Brightness"], ["contrast", "Contrast"], ["highlights", "Highlights"], ["shadows", "Shadows"], ["blackPoint", "Black point"], ["saturation", "Saturation"],
  ["vibrance", "Vibrance"], ["warmth", "Warmth"], ["tint", "Tint"], ["sharpness", "Sharpness"], ["noise", "Noise reduction"], ["vignette", "Vignette"],
];
export const LOOKS: [PhotoLook | null, string][] = [[null, "Original"], ["clear", "Clear"], ["petrol", "Petrol"], ["lateSun", "Late sun"], ["soft", "Soft"], ["blackAndWhite", "Black and white"]];
/** Width for height; 0 as it was taken, and null for any. */
export const SHAPES: [number | null, string][] = [[null, "Free"], [0, "As taken"], [1, "Square"], [4 / 3, "4:3"], [16 / 9, "16:9"]];

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const isWhole = (c: PhotoCrop) => (Object.keys(WHOLE) as (keyof PhotoCrop)[]).every((k) => c[k] === WHOLE[k]);

export const withSlider = (e: PhotoEdit, name: string, v: number): PhotoEdit => {
  const adjust = { ...e.adjust, [name]: v };
  if (v === 0) delete adjust[name];
  return { ...e, adjust };
};
export const withCrop = (e: PhotoEdit, c: PhotoCrop): PhotoEdit => ({ ...e, crop: isWhole(c) ? null : c });

/** A quarter turn of what is seen, to the right. */
export const right = (c: PhotoCrop): PhotoCrop => ({ ...c, x: 1 - c.y - c.height, y: c.x, width: c.height, height: c.width, quarters: (c.quarters + (c.mirror ? 3 : 1)) % 4 });
/** What is seen, as in a mirror. */
export const flipped = (c: PhotoCrop): PhotoCrop => ({ ...c, x: 1 - c.x - c.width, mirror: !c.mirror, degrees: c.degrees === 0 ? 0 : -c.degrees });

/** The largest part of this shape, about the middle. 4:3 of an upright photo is upright. */
export function shaped(size: PhotoSize, ratio: number, from: PhotoCrop): PhotoCrop {
  const t = turnedSize(size, from);
  const r = ratio === 0 ? t.width / t.height : t.width >= t.height ? ratio : 1 / ratio;
  const w = Math.min(t.width, t.height * r) / t.width;
  const h = Math.min(t.height, t.width / r) / t.height;
  return { ...from, x: (1 - w) / 2, y: (1 - h) / 2, width: w, height: h };
}

/** Whether nothing of this part lies outside the photo. */
export const inside = (size: PhotoSize, c: PhotoCrop): boolean =>
  [[0, 0], [1, 0], [0, 1], [1, 1]].every(([u, v]) => Object.values(sourceOf(size, c, u!, v!)).every((s) => s > -1e-6 && s < 1 + 1e-6));

/** As far from one part to another as the photo goes. Both lie the same way. */
function toward(size: PhotoSize, from: PhotoCrop, to: PhotoCrop): PhotoCrop {
  if (inside(size, to)) return to;
  const at = (k: number): PhotoCrop => ({ ...to, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, width: from.width + (to.width - from.width) * k, height: from.height + (to.height - from.height) * k });
  let [a, b] = [0, 1];
  for (let i = 0; i < 12; i++) {
    const m = (a + b) / 2;
    if (inside(size, at(m))) a = m;
    else b = m;
  }
  return at(a);
}

/** Which sides a hand has: -1 the left or upper one, 1 the right or lower one, 0 neither. Neither of both: all of it. */
export type Hold = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

/**
 * The part that stays when a hand has drawn it by dx and dy, in shares of the
 * turned picture. `ratio`: width for height that is to stay as it is, or null.
 */
export function drawn(size: PhotoSize, c: PhotoCrop, hold: Hold, dx: number, dy: number, ratio: number | null): PhotoCrop {
  if (hold.x === 0 && hold.y === 0) return toward(size, c, { ...c, x: clamp(c.x + dx, 0, 1 - c.width), y: clamp(c.y + dy, 0, 1 - c.height) });
  let [l, t, r, b] = [c.x, c.y, c.x + c.width, c.y + c.height];
  if (ratio === null) {
    if (hold.x < 0) l = clamp(l + dx, 0, r - NARROW);
    else if (hold.x > 0) r = clamp(r + dx, l + NARROW, 1);
    if (hold.y < 0) t = clamp(t + dy, 0, b - NARROW);
    else if (hold.y > 0) b = clamp(b + dy, t + NARROW, 1);
  } else {
    const whole = turnedSize(size, c);
    // How much higher a part is for one share of its width.
    const by = whole.width / whole.height / ratio;
    // The side across from the hand stays; where it draws one side only, the middle of the other does.
    const roomX = hold.x < 0 ? r : hold.x > 0 ? 1 - l : 2 * Math.min(l + c.width / 2, 1 - l - c.width / 2);
    const roomY = hold.y < 0 ? b : hold.y > 0 ? 1 - t : 2 * Math.min(t + c.height / 2, 1 - t - c.height / 2);
    const most = Math.min(roomX, roomY / by);
    const w = clamp(hold.x !== 0 ? c.width + hold.x * dx : c.width + (hold.y * dy) / by, Math.min(NARROW, most), most);
    const h = w * by;
    if (hold.x < 0) l = r - w;
    else if (hold.x === 0) l += (c.width - w) / 2;
    r = l + w;
    if (hold.y < 0) t = b - h;
    else if (hold.y === 0) t += (c.height - h) / 2;
    b = t + h;
  }
  return toward(size, c, { ...c, x: Math.max(0, l), y: Math.max(0, t), width: Math.min(1, r - l), height: Math.min(1, b - t) });
}

/** The side or corner of a box that is near a point; the middle for one inside it, and null for one that is nowhere near. */
export function holdAt(box: { left: number; top: number; width: number; height: number }, x: number, y: number, near = 26): Hold | null {
  const side = (v: number, a: number, length: number): -1 | 0 | 1 | null => {
    // In a small box each side has a third at most.
    const reach = Math.min(near, length / 3);
    if (v < a - near || v > a + length + near) return null;
    return v < a + reach ? -1 : v > a + length - reach ? 1 : 0;
  };
  const [h, v] = [side(x, box.left, box.width), side(y, box.top, box.height)];
  return h === null || v === null ? null : { x: h, y: v };
}

/** The horizon, and the largest part of what was chosen that it leaves whole. */
export const straightened = (size: PhotoSize, chosen: PhotoCrop): PhotoCrop => (chosen.degrees === 0 ? chosen : fitCrop(size, chosen));

/** x to a·x + b·y + c, y to d·x + e·y + f. */
export type Way = [a: number, b: number, c: number, d: number, e: number, f: number];
/** Of anything that only moves, turns and stretches. */
export function wayOf(f: (x: number, y: number) => { x: number; y: number }): Way {
  const [o, x, y] = [f(0, 0), f(1, 0), f(0, 1)];
  return [x.x - o.x, y.x - o.x, o.x, x.y - o.y, y.y - o.y, o.y];
}

/** How far apart the points are that sharpness and noise look at: what is one point on a screen is more of a large photo. */
export const stepOf = (s: PhotoSize): number => Math.max(1, Math.round(Math.max(s.width, s.height) / 2000));

/** How many points there are of each lightness, 0 to 255: what Auto goes by. */
export function lightsOf(rgba: ArrayLike<number>): number[] {
  const n = new Array<number>(256).fill(0);
  for (let i = 0; i + 3 < rgba.length; i += 4) n[Math.min(255, Math.floor(0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]! + 0.5))]!++;
  return n;
}

export interface AboutFile {
  /** It has more colours than most screens' (Display P3), as iPhones take them. */
  wide: boolean;
  /** Beside the picture there is a second one that says where a screen may be brighter. */
  hdr: boolean;
}
/** Read from the beginning of the file, where cameras say both. */
export function aboutPicture(head: Uint8Array): AboutFile {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const text = Array.from(head, (b) => String.fromCharCode(b)).join("");
  const u32 = (at: number) => (at + 4 <= head.length ? view.getUint32(at) : 0);
  // A colour profile lies in the file as it is, with these letters at its 36th byte. How far its red lies out says which it is: 0.44 for sRGB, 0.52 for Display P3.
  let red = 0;
  const start = text.indexOf("acsp") - 36;
  if (start >= 0)
    for (let i = 0; i < Math.min(64, u32(start + 128)); i++) {
      const tag = start + 132 + i * 12;
      if (text.startsWith("rXYZ", tag)) red = u32(start + u32(tag + 4) + 8) / 65536;
    }
  // Newer files say it with a number instead: 9 and 12 are the wide ones.
  const said = text.indexOf("colrnclx");
  const number = said >= 0 && said + 10 <= head.length ? view.getUint16(said + 8) : 0;
  return { wide: red > 0.47 || number === 9 || number === 12 || text.includes("iCCPDisplay P3"), hdr: /hdrgm:Version|HDRGainMap|urn:iso:std:iso:ts:21496/.test(text) };
}

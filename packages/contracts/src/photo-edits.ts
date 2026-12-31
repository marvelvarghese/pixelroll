// One way to write down what was done to a photo (pixelroll-editing design §1),
// and what each number of it means. The iPhone app, the Android app and the
// website each draw with their own graphics; this file says what has to come out,
// and `packages/contracts/photo-edits/samples.json`, which is made from it, is
// what all three are tested with.
//
// Whatever is missing means nothing was done. Names a reader does not know are
// kept and not applied: the edit was made with a newer version.

export const PHOTO_EDIT_VERSION = 1;
/** An edit is a short list of settings. One that is larger is something else. */
export const PHOTO_EDIT_MAX_BYTES = 8192;

/** Sliders, with their limits. Where less than nothing makes no sense they begin at 0. */
export const PHOTO_ADJUSTMENTS = {
  brightness: [-100, 100],
  contrast: [-100, 100],
  highlights: [-100, 100],
  shadows: [-100, 100],
  blackPoint: [-100, 100],
  saturation: [-100, 100],
  vibrance: [-100, 100],
  warmth: [-100, 100],
  tint: [-100, 100],
  sharpness: [0, 100],
  noise: [0, 100],
  vignette: [0, 100],
} as const satisfies Record<string, readonly [number, number]>;
export type PhotoAdjustment = keyof typeof PHOTO_ADJUSTMENTS;

/** A look is a set of sliders with a name, applied after those that somebody moved. */
export const PHOTO_LOOKS = {
  clear: { brightness: 4, contrast: 25, saturation: 18 },
  petrol: { contrast: 18, saturation: -22, warmth: -38 },
  lateSun: { brightness: 4, saturation: 18, warmth: 50 },
  soft: { brightness: 9, contrast: -30, blackPoint: -20, saturation: -15 },
  blackAndWhite: { contrast: 30, saturation: -100 },
} as const satisfies Record<string, Partial<Record<PhotoAdjustment, number>>>;
export type PhotoLook = keyof typeof PHOTO_LOOKS;

/** In this order: quarter turns to the right, a mirror left to right, the horizon, and then the part that stays. */
export interface PhotoCrop {
  /** The part that stays, in shares of the picture after its quarter turns. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 0 to 3, to the right. */
  quarters: number;
  mirror: boolean;
  /** To the right, -45 to 45, about the middle of the picture. */
  degrees: number;
}

export interface PhotoEdit {
  version: number;
  /** Only what is not 0. */
  adjust: Record<string, number>;
  /** strength: 0 to 100. */
  look: { name: string; strength: number } | null;
  crop: PhotoCrop | null;
}

export interface PhotoSize {
  width: number;
  height: number;
}

export const NO_PHOTO_EDIT: PhotoEdit = Object.freeze({ version: PHOTO_EDIT_VERSION, adjust: {}, look: null, crop: null });
const WHOLE: PhotoCrop = { x: 0, y: 0, width: 1, height: 1, quarters: 0, mirror: false, degrees: 0 };
/** The smallest part that can stay. */
const LEAST = 0.02;

const known = <T extends object>(all: T, name: string): name is Extract<keyof T, string> => Object.prototype.hasOwnProperty.call(all, name);
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, none: number): number => (typeof v === "number" && Number.isFinite(v) ? v : none);

/**
 * What somebody wrote down, with every limit kept, or null where it is no edit.
 * `size` is the photo's, as it is shown before any edit: what the iPhone app
 * wrote before this format needs it.
 */
export function readPhotoEdit(value: unknown, size: PhotoSize): PhotoEdit | null {
  if (!isObject(value)) return null;
  if (value.version === undefined) return beforeFormat(value, size);
  if (typeof value.version !== "number" || !Number.isInteger(value.version) || value.version < 1) return null;
  const adjust: Record<string, number> = {};
  for (const [name, v] of Object.entries(isObject(value.adjust) ? value.adjust : {})) {
    const [least, most] = known(PHOTO_ADJUSTMENTS, name) ? PHOTO_ADJUSTMENTS[name] : [-100, 100];
    const n = clamp(num(v, 0), least, most);
    if (n !== 0) adjust[name] = n;
  }
  let look: PhotoEdit["look"] = null;
  if (isObject(value.look) && typeof value.look.name === "string" && value.look.name !== "") {
    const strength = clamp(num(value.look.strength, 100), 0, 100);
    if (strength > 0) look = { name: value.look.name.slice(0, 64), strength };
  }
  let crop: PhotoCrop | null = null;
  if (isObject(value.crop)) {
    const c = value.crop;
    const width = clamp(num(c.width, 1), LEAST, 1);
    const height = clamp(num(c.height, 1), LEAST, 1);
    crop = {
      x: clamp(num(c.x, 0), 0, 1 - width),
      y: clamp(num(c.y, 0), 0, 1 - height),
      width,
      height,
      quarters: ((Math.round(num(c.quarters, 0)) % 4) + 4) % 4,
      mirror: c.mirror === true,
      degrees: clamp(num(c.degrees, 0), -45, 45),
    };
    if (isWhole(crop)) crop = null;
  }
  return { version: value.version, adjust, look, crop };
}

const isWhole = (c: PhotoCrop): boolean => c.x === 0 && c.y === 0 && c.width === 1 && c.height === 1 && c.quarters === 0 && !c.mirror && c.degrees === 0;

/** What the iPhone app kept before there was one format: four sliders, a look by its English name, a shape and the horizon. */
function beforeFormat(v: Record<string, unknown>, size: PhotoSize): PhotoEdit | null {
  if (!["light", "contrast", "colour", "warmth", "look", "turn", "ratio"].some((k) => k in v)) return null;
  const looks: Record<string, PhotoLook> = { Clear: "clear", Petrol: "petrol", "Late sun": "lateSun", Soft: "soft", "Black and white": "blackAndWhite" };
  const name = typeof v.look === "string" ? looks[v.look] : undefined;
  const ratio = Math.max(0, num(v.ratio, 0));
  const degrees = clamp(num(v.turn, 0), -30, 30);
  let crop: Partial<PhotoCrop> | undefined;
  if (ratio > 0 || degrees !== 0) {
    let { width: w, height: h } = size;
    // A shape followed the photo: 4:3 of an upright photo was upright.
    const r = ratio === 0 ? w / h : w >= h ? ratio : 1 / ratio;
    if (w / h > r) w = h * r;
    else h = w / r;
    // The photo was made so much larger that, turned, it filled the frame. The same part of it is this much smaller.
    const a = (Math.abs(degrees) * Math.PI) / 180;
    const k = Math.max((w * Math.cos(a) + h * Math.sin(a)) / size.width, (w * Math.sin(a) + h * Math.cos(a)) / size.height);
    const width = w / k / size.width;
    const height = h / k / size.height;
    crop = { x: (1 - width) / 2, y: (1 - height) / 2, width, height, degrees };
  }
  return readPhotoEdit({ version: 1, adjust: { brightness: v.light, contrast: v.contrast, saturation: v.colour, warmth: v.warmth }, look: name && { name, strength: 100 }, crop }, size);
}

/** As short as it can be: nothing that says nothing. */
export function writePhotoEdit(e: PhotoEdit): Record<string, unknown> {
  const out: Record<string, unknown> = { version: e.version };
  if (Object.keys(e.adjust).length > 0) out.adjust = e.adjust;
  if (e.look) out.look = e.look;
  if (e.crop) out.crop = Object.fromEntries(Object.entries(e.crop).filter(([k, v]) => v !== WHOLE[k as keyof PhotoCrop]));
  return out;
}

export const isNoPhotoEdit = (e: PhotoEdit): boolean => Object.keys(e.adjust).length === 0 && e.look === null && e.crop === null;
/** Something in it is unknown here, so what is shown is not all that was done. */
export const isNewerPhotoEdit = (e: PhotoEdit): boolean =>
  e.version > PHOTO_EDIT_VERSION || (e.look !== null && !known(PHOTO_LOOKS, e.look.name)) || Object.keys(e.adjust).some((k) => !known(PHOTO_ADJUSTMENTS, k));

// Shape

/** How large the picture is after its quarter turns. */
export const turnedSize = (size: PhotoSize, c: PhotoCrop | null): PhotoSize => (c && c.quarters % 2 === 1 ? { width: size.height, height: size.width } : size);

/** How large what comes out is, in whole pixels. */
export function croppedSize(size: PhotoSize, c: PhotoCrop | null): PhotoSize {
  const t = turnedSize(size, c);
  return { width: Math.max(1, Math.round(t.width * (c?.width ?? 1))), height: Math.max(1, Math.round(t.height * (c?.height ?? 1))) };
}

/** Where a point of the picture that comes out lies in the photo. Both in shares, from the top left. */
export function sourceOf(size: PhotoSize, crop: PhotoCrop | null, u: number, v: number): { x: number; y: number } {
  const c = crop ?? WHOLE;
  const t = turnedSize(size, c);
  const dx = (c.x + u * c.width - 0.5) * t.width;
  const dy = (c.y + v * c.height - 0.5) * t.height;
  const a = (c.degrees * Math.PI) / 180;
  let x = (dx * Math.cos(a) + dy * Math.sin(a)) / t.width + 0.5;
  const y = (dy * Math.cos(a) - dx * Math.sin(a)) / t.height + 0.5;
  if (c.mirror) x = 1 - x;
  switch (c.quarters) {
    case 1: return { x: y, y: 1 - x };
    case 2: return { x: 1 - x, y: 1 - y };
    case 3: return { x: 1 - y, y: x };
    default: return { x, y };
  }
}

/** The same part, made smaller about its middle until none of it lies outside the photo. */
export function fitCrop(size: PhotoSize, c: PhotoCrop): PhotoCrop {
  const t = turnedSize(size, c);
  const a = (c.degrees * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const mx = (c.x + c.width / 2 - 0.5) * t.width;
  const my = (c.y + c.height / 2 - 0.5) * t.height;
  // The middle, as the photo has it. One that lies outside is brought in first.
  const px = clamp(mx * cos + my * sin, -t.width * 0.49, t.width * 0.49);
  const py = clamp(my * cos - mx * sin, -t.height * 0.49, t.height * 0.49);
  let k = 1;
  for (const [sx, sy] of [[1, 1], [1, -1]] as const) {
    const hx = (sx * c.width * t.width) / 2;
    const hy = (sy * c.height * t.height) / 2;
    const rx = Math.abs(hx * cos + hy * sin);
    const ry = Math.abs(hy * cos - hx * sin);
    k = Math.min(k, (t.width / 2 - Math.abs(px)) / rx, (t.height / 2 - Math.abs(py)) / ry);
  }
  const width = c.width * k;
  const height = c.height * k;
  const x = (px * cos - py * sin) / t.width + 0.5 - width / 2;
  const y = (py * cos + px * sin) / t.height + 0.5 - height / 2;
  return { ...c, x: clamp(x, 0, 1 - width), y: clamp(y, 0, 1 - height), width, height };
}

// Light and colour. A colour is what the picture's file holds, 0 to 1, in the
// colours of the picture itself: a photo with more colours than sRGB keeps them.

export type Rgb = [number, number, number];
const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const coded = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const luma = (c: Rgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const each = (c: Rgb, f: (v: number) => number): Rgb => [f(c[0]), f(c[1]), f(c[2])];

/** The sliders, one after another in this order. What was over 1 on the way can be had back by the next. */
function slide(from: Rgb, a: Readonly<Record<string, number>>): Rgb {
  const s = (name: PhotoAdjustment): number => (a[name] ?? 0) / 100;
  let c = from;
  if (s("brightness") !== 0) {
    const gain = 2 ** (s("brightness") * 1.4);
    c = each(c, (v) => coded(linear(v) * gain));
  }
  if (s("highlights") !== 0 || s("shadows") !== 0) {
    const y = clamp(luma(c), 0, 1);
    const k = 1 + 0.9 * s("shadows") * (1 - y) ** 3 + 0.9 * s("highlights") * (1 - y) * y * y;
    c = each(c, (v) => v * k);
  }
  if (s("blackPoint") !== 0) {
    const p = 0.12 * s("blackPoint");
    c = each(c, (v) => (v - p) / (1 - p));
  }
  if (s("contrast") !== 0) {
    const k = 0.8 * s("contrast");
    c = each(c, (v) => { const x = clamp(v, 0, 1); return v + k * x * (1 - x) * (2 * x - 1); });
  }
  if (s("warmth") !== 0 || s("tint") !== 0) {
    const r = (1 + 0.16 * s("warmth")) * (1 + 0.06 * s("tint"));
    const g = 1 - 0.1 * s("tint");
    const b = (1 - 0.2 * s("warmth")) * (1 + 0.06 * s("tint"));
    // Grey gets a colour and stays as light as it was.
    const n = luma([r, g, b]);
    c = [(c[0] * r) / n, (c[1] * g) / n, (c[2] * b) / n];
  }
  if (s("saturation") !== 0 || s("vibrance") !== 0) {
    const y = luma(c);
    // Vibrance leaves alone what has much colour already.
    const much = clamp(Math.max(...c) - Math.min(...c), 0, 1);
    const k = (1 + s("saturation")) * (1 + 0.9 * s("vibrance") * (1 - much));
    c = each(c, (v) => y + (v - y) * k);
  }
  return c;
}

/** One colour as the edit makes it. Sharpness, noise and the vignette are about more than one point. */
export function editedColour(from: Rgb, e: PhotoEdit): Rgb {
  const c = slide(from, e.adjust);
  let out = c;
  if (e.look && known(PHOTO_LOOKS, e.look.name)) {
    const l = slide(each(c, (v) => clamp(v, 0, 1)), PHOTO_LOOKS[e.look.name]);
    const k = e.look.strength / 100;
    out = [0, 1, 2].map((i) => c[i]! + (l[i]! - c[i]!) * k) as Rgb;
  }
  return each(out, (v) => clamp(v, 0, 1));
}

/** What a point of the picture that comes out is multiplied with. u, v: 0 to 1, from the top left. */
export function vignetteAt(size: PhotoSize, much: number, u: number, v: number): number {
  const d = Math.hypot((u - 0.5) * size.width, (v - 0.5) * size.height) / Math.hypot(size.width / 2, size.height / 2);
  const t = clamp((d - 0.35) / 0.65, 0, 1);
  return 1 - 0.7 * (clamp(much, 0, 100) / 100) * t * t * (3 - 2 * t);
}

/**
 * What Auto sets, from how light the photo is: how many points there are of each
 * lightness, 0 to 255. Careful: somebody who wants more moves the sliders on.
 */
export function autoAdjust(lights: readonly number[]): Partial<Record<PhotoAdjustment, number>> {
  const all = lights.reduce((a, b) => a + b, 0);
  if (lights.length !== 256 || all <= 0) return {};
  const at = (share: number): number => {
    let n = 0;
    for (let i = 0; i < 256; i++) if ((n += lights[i]!) >= share * all) return i;
    return 255;
  };
  const between = (a: number, b: number): number => lights.slice(a, b).reduce((x, y) => x + y, 0) / all;
  const low = at(0.005);
  const mid = clamp(at(0.5), 8, 247);
  const high = at(0.995);
  const out: Partial<Record<PhotoAdjustment, number>> = {
    brightness: Math.round(clamp((Math.log2(linear(0.48) / linear(mid / 255)) / 1.4) * 45, -35, 45)),
    contrast: Math.round(clamp((215 - (high - low)) / 4, 0, 30)),
    highlights: -Math.round(clamp(between(244, 256) * 400, 0, 40)),
    shadows: Math.round(clamp(between(0, 40) * 80, 0, 35)),
    blackPoint: Math.round(clamp((low / 255 / 0.12) * 60, 0, 50)),
    vibrance: 12,
  };
  for (const k of Object.keys(out) as PhotoAdjustment[]) if (!out[k]) delete out[k];
  return out;
}

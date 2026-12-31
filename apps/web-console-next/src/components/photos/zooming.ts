// The arithmetic of looking closer at one photo. No React.

export interface Size {
  w: number;
  h: number;
}
/** How much larger than to fit, and how far the photo's middle is from the window's. */
export interface Closer {
  k: number;
  x: number;
  y: number;
}
export const FIT: Closer = { k: 1, x: 0, y: 0 };
export const MOST = 6;

export function fitted(photo: Size | null, stage: Size): Size {
  if (!photo || !photo.w || !photo.h || !stage.w || !stage.h) return stage;
  const s = Math.min(stage.w / photo.w, stage.h / photo.h);
  return { w: photo.w * s, h: photo.h * s };
}

/** Larger or smaller around a point, which stays where it is. Points are from the stage's middle. */
export function around(at: Closer, k: number, p: { x: number; y: number }): Closer {
  const by = k / at.k;
  return { k, x: p.x - (p.x - at.x) * by, y: p.y - (p.y - at.y) * by };
}

/** As far as a photo may be moved: until its edge is at the stage's, or not at all where it has room. */
export function roomOf(k: number, photo: Size, stage: Size): { x: number; y: number } {
  return { x: Math.max(0, (photo.w * k - stage.w) / 2), y: Math.max(0, (photo.h * k - stage.h) / 2) };
}
export function within(at: Closer, photo: Size, stage: Size): Closer {
  const k = Math.max(1, Math.min(MOST, at.k));
  const now = k === at.k ? at : around(at, k, { x: 0, y: 0 });
  const room = roomOf(k, photo, stage);
  return { k, x: Math.max(-room.x, Math.min(room.x, now.x)), y: Math.max(-room.y, Math.min(room.y, now.y)) };
}

/** Beyond an end it follows less and less. */
export const gives = (over: number, room: number): number => (over === 0 ? 0 : Math.sign(over) * (1 - 1 / ((Math.abs(over) * 0.55) / room + 1)) * room);
export function loosely(at: Closer, photo: Size, stage: Size): Closer {
  const k = at.k > MOST ? MOST * (at.k / MOST) ** 0.35 : at.k;
  const room = roomOf(Math.max(1, k), photo, stage);
  const soft = (v: number, r: number, size: number) => (Math.abs(v) <= r ? v : Math.sign(v) * r + gives(v - Math.sign(v) * r, size));
  return { k, x: soft(at.x, room.x, stage.w), y: soft(at.y, room.y, stage.h) };
}

/** What a double tap goes to: until it fills the stage, and 2.4 times at the least. */
export const tapped = (photo: Size, stage: Size): number => Math.min(MOST, Math.max(2.4, stage.w / photo.w, stage.h / photo.h));

/**
 * The photo in its square on the wall, as a scale and a move of the stage, and
 * what is cut off so that only the square's middle is seen. `t`: 0 there, 1 here.
 */
export function flight(t: number, tile: { x: number; y: number; size: number }, photo: Size, stage: Size): { x: number; y: number; k: number; cut: { x: number; y: number } } {
  const side = Math.min(photo.w, photo.h);
  const small = tile.size / side;
  const mix = (a: number, b: number) => a + (b - a) * t;
  const [cx, cy] = [Math.max(0, Math.min(1, t)), Math.max(0, Math.min(1, t))];
  return {
    x: mix(tile.x + tile.size / 2 - stage.w / 2, 0),
    y: mix(tile.y + tile.size / 2 - stage.h / 2, 0),
    k: Math.max(0.01, mix(small, 1)),
    cut: { x: ((stage.w - side) / 2) * (1 - cx), y: ((stage.h - side) / 2) * (1 - cy) },
  };
}

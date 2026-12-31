// The arithmetic of making photos larger and smaller by hand. No React.
//
// The wall is drawn at one size and scaled while the fingers move. Far enough
// towards the next size, that one takes over at the scale at which its photos
// are as large as those it replaces, so nothing jumps.

/** How far towards the next size it takes over while the fingers are down, and when they let go. */
const TAKES = 0.6;
const MEANT = 0.28;
/** How much is left of a pinch that leads nowhere. */
const GIVES = 0.35;

export interface Pinch {
  size: number;
  /** What the wall is drawn at, times its size. */
  scale: number;
}

/** How wide a photo is at each size. */
type Widths = readonly number[];

/** After the fingers moved by `by` (1: not at all). */
export function pinched(p: Pinch, by: number, widths: Widths): Pinch {
  let { size, scale } = { size: p.size, scale: p.scale * by };
  for (;;) {
    const next = size + (scale > 1 ? -1 : 1);
    const to = widths[next];
    if (to === undefined || to === widths[size]) return { size, scale };
    const ratio = to / widths[size]!;
    if (Math.log(scale) / Math.log(ratio) < TAKES) return { size, scale };
    size = next;
    scale /= ratio;
  }
}

/** What is drawn: beyond the largest and the smallest it gives way a little. */
export function drawn(p: Pinch, widths: Widths): number {
  const beyond = p.scale > 1 ? p.size === 0 : p.size === widths.length - 1;
  return beyond ? p.scale ** GIVES : p.scale;
}

/** The size it comes to rest at. */
export function settled(p: Pinch, widths: Widths): number {
  const next = p.size + (p.scale > 1 ? -1 : 1);
  const to = widths[next];
  if (to === undefined || p.scale === 1 || to === widths[p.size]) return p.size;
  return Math.log(p.scale) / Math.log(to / widths[p.size]!) > MEANT ? next : p.size;
}

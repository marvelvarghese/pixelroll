// Movements that start as fast as the finger was, and come to rest. No React.

export const isStill = (): boolean => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** As the phones have it: how long one takes in seconds, and how much it swings (1: not at all). */
export interface Spring {
  response: number;
  damping: number;
}
export const ZOOM: Spring = { response: 0.42, damping: 0.9 };
export const PAGES: Spring = { response: 0.36, damping: 0.98 };

/** One step of `dt` seconds towards `to`. */
export function sprung(at: { x: number; v: number }, to: number, s: Spring, dt: number): { x: number; v: number } {
  const k = (2 * Math.PI) / s.response;
  let { x, v } = at;
  for (let left = Math.min(0.064, dt); left > 0; left -= 0.004) {
    const h = Math.min(left, 0.004);
    v += (k * k * (to - x) - 2 * s.damping * k * v) * h;
    x += v * h;
  }
  return { x, v };
}

/** Runs from `from` to `to`; the answer stops it where it is. `near`: how close counts as there. */
export function spring({ from, to, speed = 0, by, near, draw, done }: { from: number; to: number; speed?: number; by: Spring; near: number; draw: (x: number) => void; done?: () => void }): () => void {
  let at = { x: from, v: speed };
  let last = performance.now();
  let frame = 0;
  const step = (now: number) => {
    at = sprung(at, to, by, Math.max(0, now - last) / 1000);
    last = now;
    if (Math.abs(to - at.x) < near && Math.abs(at.v) < near * 30) {
      draw(to);
      done?.();
      return;
    }
    draw(at.x);
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

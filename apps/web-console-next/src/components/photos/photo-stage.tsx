"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import { isStill, PAGES, spring, ZOOM } from "./spring";
import { around, FIT, fitted, flight, gives, loosely, MOST, tapped, within, type Closer, type Size } from "./zooming";

// One photo large, and what fingers do to it, as in the phone apps: it grows
// out of its square and goes back into it, turns like a page, comes closer
// under two fingers or a double tap, and is pulled down to be put away.

const GAP = 20;
/** Pulled this far, or thrown this fast, it is put away or turned. */
const FAR = 96;
const THROWN = 650;
const TURNED = 500;

export interface StageHandle {
  /** Back into its square, and then `then`. */
  leave: (then: () => void) => void;
  /** Closer, or back to all of it. */
  zoom: (on: boolean) => void;
}

interface Pages {
  before: string | null;
  now: string;
  after: string | null;
}

const tileOf = (id: string) => document.querySelector<HTMLElement>(`[data-wall] [data-photo="${CSS.escape(id)}"]`);

export const PhotoStage = React.forwardRef<StageHandle, {
  pages: Pages;
  /** Its size, for as long as its picture is not there to say so. Null: there is no picture. */
  photo: Size | null;
  /** One can look closer at it: a video cannot be. */
  canCloser: boolean;
  /** What each page holds. */
  page: (which: keyof Pages, closer: boolean) => React.ReactNode;
  onTurn: (to: "before" | "after") => void;
  /** It was pulled down or pinched away; `leave` was done already. */
  onLeft: () => void;
  onCloser: (on: boolean) => void;
  onMore: () => void;
  onTap: () => void;
  /** Fades with the pull: what is behind the photo, and the bars. */
  behind: React.RefObject<HTMLElement | null>;
  bars: React.RefObject<HTMLElement | null>[];
  label: string;
  className?: string;
}>(function PhotoStage({ pages, photo, canCloser, page, onTurn, onLeft, onCloser, onMore, onTap, behind, bars, className, label }, handle) {
  const stage = React.useRef<HTMLDivElement>(null);
  const track = React.useRef<HTMLDivElement>(null);
  const inner = React.useRef<HTMLDivElement>(null);
  const at = React.useRef<Closer>(FIT);
  const slid = React.useRef(0);
  const pulled = React.useRef({ x: 0, y: 0 });
  const stop = React.useRef<() => void>(() => undefined);
  const [closer, setCloser] = React.useState(false);
  const gone = React.useRef(false);
  const is = React.useRef({ pages, photo, canCloser, onTurn, onLeft, onCloser, onMore, onTap });
  is.current = { pages, photo, canCloser, onTurn, onLeft, onCloser, onMore, onTap };

  const sizeOf = (): Size => ({ w: stage.current?.clientWidth || 1, h: stage.current?.clientHeight || 1 });
  const fit = () => {
    // As it is drawn: what a file says of itself may be from before it was turned.
    const img = inner.current?.querySelector("img");
    return fitted(img?.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight } : is.current.photo, sizeOf());
  };
  const fade = (q: number, quick = q) => {
    if (behind.current) behind.current.style.opacity = q === 1 ? "" : String(q);
    for (const b of bars) if (b.current) b.current.style.opacity = quick === 1 ? "" : String(quick);
  };
  const put = (x: number, y: number, k: number, cut = "") => {
    const el = inner.current;
    if (!el) return;
    el.style.transform = x || y || k !== 1 ? `translate(${x}px, ${y}px) scale(${k})` : "";
    el.style.clipPath = cut;
  };
  const drawCloser = (c: Closer) => {
    at.current = c;
    put(c.x, c.y, c.k);
    const on = c.k > 1.02;
    if (on !== was.current) {
      was.current = on;
      setCloser(on);
      is.current.onCloser(on);
    }
  };
  const was = React.useRef(false);
  const drawSlide = (x: number) => {
    slid.current = x;
    if (track.current) track.current.style.transform = x ? `translateX(${x}px)` : "";
  };
  const drawPull = (x: number, y: number) => {
    pulled.current = { x, y };
    const q = Math.max(0, Math.min(1, y / (sizeOf().h * 0.6)));
    put(x, y, 1 - q * 0.35);
    fade(1 - q * 0.9, Math.max(0, 1 - q * 4));
  };

  /** Where the photo's square is on the screen, from the stage's corner. */
  const square = () => {
    const el = tileOf(is.current.pages.now);
    const s = stage.current;
    if (!el || !s || !is.current.photo) return null;
    const [r, o] = [el.getBoundingClientRect(), s.getBoundingClientRect()];
    if (r.bottom < 60 || r.top > window.innerHeight - 20 || r.width < 8) return null;
    return { el, x: r.left - o.left, y: r.top - o.top, size: r.width };
  };
  const fly = (t: number, tile: { x: number; y: number; size: number }, from: { x: number; y: number; k: number } | null = null) => {
    const f = flight(t, tile, fit(), sizeOf());
    // Put away from where it was pulled to: it starts there and not from the middle.
    const q = from ? Math.max(0, t) : 0;
    put(f.x + (from ? from.x * q : 0), f.y + (from ? from.y * q : 0), f.k * (from ? 1 + (from.k - 1) * q : 1), `inset(${f.cut.y}px ${f.cut.x}px)`);
  };

  const leave = (then: () => void) => {
    if (gone.current) return;
    gone.current = true;
    stop.current();
    const end = () => {
      for (const el of document.querySelectorAll<HTMLElement>("[data-away]")) delete el.dataset["away"];
      then();
    };
    const tile = isStill() ? null : square();
    if (!tile) {
      // No square to go to: it fades.
      const whole = stage.current?.closest<HTMLElement>("[role=dialog]");
      if (!whole?.animate) return end();
      const a = whole.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" });
      a.onfinish = end;
      return;
    }
    const q0 = behind.current ? Number(behind.current.style.opacity || 1) : 1;
    const start = pulled.current.y || at.current.k > 1 ? { x: pulled.current.x + at.current.x, y: pulled.current.y + at.current.y, k: pulled.current.y ? 1 - Math.min(1, pulled.current.y / (sizeOf().h * 0.6)) * 0.35 : at.current.k } : null;
    stop.current = spring({
      from: 1, to: 0, by: ZOOM, near: 0.004,
      draw: (t) => {
        fly(t, tile, start);
        fade(Math.max(0, t) * q0, Math.max(0, t * 3 - 2) * q0);
      },
      done: end,
    });
  };

  // It grows out of its square, once, when it comes onto the page.
  React.useLayoutEffect(() => {
    const tile = isStill() ? null : square();
    if (tile) {
      tile.el.dataset["away"] = "";
      fly(0, tile);
      fade(0, 0);
      stop.current = spring({
        from: 0, to: 1, by: ZOOM, near: 0.002,
        draw: (t) => {
          fly(t, tile);
          fade(Math.max(0, Math.min(1, t)), Math.max(0, Math.min(1, t * 2 - 1)));
        },
        done: () => {
          put(0, 0, 1);
          fade(1);
        },
      });
    }
    return () => {
      stop.current();
      for (const el of document.querySelectorAll<HTMLElement>("[data-away]")) delete el.dataset["away"];
    };
  }, []);

  // What was the middle page is as it was, once it is beside.
  React.useLayoutEffect(() => {
    const el = inner.current;
    return () => {
      if (el) el.style.transform = el.style.clipPath = "";
    };
  }, [pages.now]);
  // Another photo: the page that was beside is the middle one now.
  const shown = React.useRef(pages.now);
  React.useLayoutEffect(() => {
    if (shown.current === pages.now) return;
    shown.current = pages.now;
    stop.current();
    drawSlide(0);
    drawCloser(FIT);
    pulled.current = { x: 0, y: 0 };
    fade(1);
    for (const el of document.querySelectorAll<HTMLElement>("[data-away]")) delete el.dataset["away"];
  }, [pages.now]);

  const rest = (to: Closer, speed = 0) => {
    stop.current();
    const from = at.current;
    if (isStill()) return drawCloser(to);
    stop.current = spring({ from: 0, to: 1, speed, by: ZOOM, near: 0.002, draw: (t) => drawCloser({ k: from.k + (to.k - from.k) * t, x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }), done: () => drawCloser(to) });
  };
  const turn = (to: "before" | "after" | null, speed: number) => {
    stop.current();
    const w = sizeOf().w + GAP;
    const end = to === "before" ? w : to === "after" ? -w : 0;
    const done = () => to && is.current.onTurn(to);
    if (isStill()) {
      drawSlide(0);
      return void done();
    }
    stop.current = spring({ from: slid.current, to: end, speed, by: PAGES, near: 0.5, draw: drawSlide, done });
  };

  React.useImperativeHandle(handle, () => ({
    leave,
    zoom: (on) => rest(on ? within({ k: tapped(fit(), sizeOf()), x: 0, y: 0 }, fit(), sizeOf()) : FIT),
  }));

  // ── fingers ──
  React.useEffect(() => {
    const el = stage.current!;
    const down = new Map<number, { x: number; y: number }>();
    let mode: "leaf" | "pull" | "more" | "pan" | "pinch" | null = null;
    let start = { x: 0, y: 0, t: 0 };
    let from: Closer = FIT;
    let two = { x: 0, y: 0, apart: 1 };
    let track: { x: number; y: number; t: number }[] = [];
    let last = { x: 0, y: 0, t: 0 };
    let single: ReturnType<typeof setTimeout> | undefined;
    const middle = (x: number, y: number) => {
      const r = el.getBoundingClientRect();
      return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 };
    };
    const pair = () => {
      const [a, b] = [...down.values()] as [{ x: number; y: number }, { x: number; y: number }];
      return { ...middle((a.x + b.x) / 2, (a.y + b.y) / 2), apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    };
    const speed = () => {
      const now = performance.now();
      const old = track.find((p) => now - p.t < 90);
      const end = track.at(-1);
      if (!old || !end || end.t - old.t < 8) return { x: 0, y: 0 };
      return { x: ((end.x - old.x) / (end.t - old.t)) * 1000, y: ((end.y - old.y) / (end.t - old.t)) * 1000 };
    };
    const own = (t: EventTarget | null, y: number) => {
      const node = t as HTMLElement | null;
      // A video's own buttons are at its lower edge.
      const video = node?.closest("video");
      return Boolean(node?.closest("button, a, input")) || (video ? y > video.getBoundingClientRect().bottom - 84 : false);
    };
    const onDown = (e: PointerEvent) => {
      if (gone.current || (e.pointerType === "mouse" && e.button !== 0) || own(e.target, e.clientY)) return;
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 1) {
        stop.current();
        mode = null;
        start = { x: e.clientX, y: e.clientY, t: performance.now() };
        from = at.current;
        track = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
        // Caught while it turned: it goes on from there.
        if (Math.abs(slid.current) > 1) {
          mode = "leaf";
          start.x -= slid.current;
        }
      } else if (down.size === 2 && is.current.canCloser && mode !== "leaf" && mode !== "pull") {
        mode = "pinch";
        two = pair();
        from = at.current;
        for (const id of down.keys()) el.setPointerCapture?.(id);
      }
    };
    const onMove = (e: PointerEvent) => {
      if (!down.has(e.pointerId)) return;
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      track.push({ x: e.clientX, y: e.clientY, t: performance.now() });
      if (track.length > 12) track.shift();
      const [dx, dy] = [e.clientX - start.x, e.clientY - start.y];
      if (mode === "pinch") {
        if (down.size < 2) return;
        const p = pair();
        const c = around(from, Math.max(0.4, from.k * (p.apart / two.apart)), two);
        drawCloser(loosely({ k: c.k, x: c.x + p.x - two.x, y: c.y + p.y - two.y }, fit(), sizeOf()));
        return;
      }
      if (mode === null) {
        if (Math.hypot(dx, dy) < 8) return;
        // A mouse moves a photo that is close, and nothing else: it has buttons for the rest.
        if (at.current.k > 1.02) mode = "pan";
        else if (e.pointerType === "mouse") return void down.delete(e.pointerId);
        else mode = Math.abs(dx) > Math.abs(dy) ? "leaf" : dy > 0 ? "pull" : "more";
        el.setPointerCapture?.(e.pointerId);
        if (mode === "pull") tileOf(is.current.pages.now)?.setAttribute("data-away", "");
      }
      if (mode === "leaf") {
        const there = dx > 0 ? is.current.pages.before : is.current.pages.after;
        if (!isStill()) drawSlide(there ? dx : gives(dx, sizeOf().w));
      } else if (mode === "pull") drawPull(dx, Math.max(0, dy));
      else if (mode === "pan") drawCloser(loosely({ k: from.k, x: from.x + dx, y: from.y + dy }, fit(), sizeOf()));
    };
    const tap = (e: PointerEvent) => {
      const now = performance.now();
      const p = middle(e.clientX, e.clientY);
      if (is.current.canCloser && now - last.t < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40) {
        clearTimeout(single);
        last = { x: 0, y: 0, t: 0 };
        rest(at.current.k > 1.02 ? FIT : within(around(FIT, tapped(fit(), sizeOf()), p), fit(), sizeOf()));
        return;
      }
      last = { x: e.clientX, y: e.clientY, t: now };
      if (e.pointerType !== "mouse" && !(e.target as HTMLElement).closest("video")) single = setTimeout(() => is.current.onTap(), is.current.canCloser ? 330 : 0);
    };
    const onUp = (e: PointerEvent) => {
      if (!down.delete(e.pointerId)) return;
      const cancelled = e.type === "pointercancel";
      if (mode === "pinch") {
        if (down.size) return;
        mode = null;
        // Pinched well below its size: it is put away, as with a pull.
        if (at.current.k < 0.72 && !cancelled) return leave(() => is.current.onLeft());
        return rest(within(at.current, fit(), sizeOf()));
      }
      if (down.size) return;
      const v = cancelled ? { x: 0, y: 0 } : speed();
      const [dx, dy] = [e.clientX - start.x, e.clientY - start.y];
      // A press that moved between two looks is a turn too, as with a pen or a script.
      if (mode === null && !cancelled && Math.abs(dx) > 56 && Math.abs(dy) < 60 && at.current.k <= 1.02) mode = "leaf";
      if (mode === null) return cancelled ? undefined : tap(e);
      const did = mode;
      mode = null;
      if (did === "leaf") {
        const { before, after } = is.current.pages;
        const w = sizeOf().w;
        const far = isStill() ? 56 : w / 2;
        const back = before && (dx > far || (v.x > TURNED && dx > 0) || (track.length < 3 && dx > 56));
        const on = after && (dx < -far || (v.x < -TURNED && dx < 0) || (track.length < 3 && dx < -56));
        turn(cancelled ? null : back ? "before" : on ? "after" : null, v.x);
      } else if (did === "pull") {
        if (!cancelled && (dy > FAR || v.y > THROWN)) return leave(() => is.current.onLeft());
        const p = pulled.current;
        tileOf(is.current.pages.now)?.removeAttribute("data-away");
        if (isStill()) return drawPull(0, 0);
        stop.current = spring({ from: 1, to: 0, by: PAGES, near: 0.003, draw: (t) => drawPull(p.x * t, p.y * t), done: () => drawPull(0, 0) });
      } else if (did === "more") {
        if (!cancelled && dy < -56) is.current.onMore();
      } else if (did === "pan") {
        // It runs on, and stops softly at the edge.
        const c = at.current;
        rest(within({ k: c.k, x: c.x + v.x * 0.18, y: c.y + v.y * 0.18 }, fit(), sizeOf()));
      }
    };
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (e: WheelEvent) => {
      if (!is.current.canCloser || gone.current) return;
      if (e.ctrlKey) {
        e.preventDefault();
        stop.current();
        const by = Math.exp(-Math.max(-60, Math.min(60, e.deltaMode ? e.deltaY * 30 : e.deltaY)) / 120);
        drawCloser(loosely(around(at.current, Math.max(0.8, Math.min(MOST * 1.1, at.current.k * by)), middle(e.clientX, e.clientY)), fit(), sizeOf()));
        clearTimeout(quiet);
        quiet = setTimeout(() => rest(within(at.current, fit(), sizeOf())), 140);
      } else if (at.current.k > 1.02) {
        e.preventDefault();
        stop.current();
        drawCloser(within({ ...at.current, x: at.current.x - e.deltaX, y: at.current.y - e.deltaY }, fit(), sizeOf()));
      }
    };
    const none = (e: Event) => e.preventDefault();
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", none);
    const watch = new ResizeObserver(() => at.current.k > 1 && drawCloser(within(at.current, fit(), sizeOf())));
    watch.observe(el);
    return () => {
      clearTimeout(single);
      clearTimeout(quiet);
      watch.disconnect();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", none);
    };
  }, []);

  /** With the keyboard: closer, away again, and about. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!canCloser || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest("button, video, input")) return;
    const c = at.current;
    const move = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault();
      rest(within(around(c, c.k * (e.key === "-" ? 1 / 1.5 : 1.5), { x: 0, y: 0 }), fit(), sizeOf()));
    } else if (move && c.k > 1.02) {
      e.preventDefault();
      const s = sizeOf();
      rest(within({ k: c.k, x: c.x + move[0]! * s.w * 0.2, y: c.y + move[1]! * s.h * 0.2 }, fit(), s));
    }
  };

  const place = (which: keyof Pages) => (which === "now" ? "0" : `calc(${which === "before" ? "-100%" : "100%"} ${which === "before" ? "-" : "+"} ${GAP}px)`);
  return (
    <div ref={stage} tabIndex={-1} data-stage aria-label={label} role="group" onKeyDown={onKeyDown} className={cn("relative min-h-0 flex-1 touch-none select-none overflow-visible outline-none", closer && "cursor-grab active:cursor-grabbing", className)}>
      <div ref={track} className="absolute inset-0">
        {(["before", "now", "after"] as const).map((which) => {
          const id = pages[which];
          if (!id) return null;
          return (
            <div key={id} aria-hidden={which === "now" ? undefined : true} className="absolute inset-0" style={{ transform: which === "now" ? undefined : `translateX(${place(which)})` }}>
              <div ref={which === "now" ? inner : undefined} className="absolute inset-0">
                {page(which, which === "now" && closer)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});

"use client";

import * as React from "react";
import { Check, Heart, ImageOff, Layers, LockOpen, Loader2, Play, ShieldAlert, ShieldX, Zap } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { lengthOf, photoName } from "./describe";
import { cornerOf, fitOf, HEADING, isNarrow, layoutOf, move, placeAt, rowAt, rowsBetween, sectionAt, SIZES, stretch, type GridLayout, type GridMove, type GridPlace } from "./grid-layout";
import { useBare } from "./vault";
import { PhotoImage, pictureOf } from "./photo-image";
import { JoinedSource, type PhotoSource } from "./photo-source";
import { drawn, pinched, settled, type Pinch } from "./pinch";
import { copiesLabel, copiesTone } from "./photos";
import { setSize, sizeOf, useWall } from "./wall";

/** The source, read again whenever it changes. */
export function useSource(source: PhotoSource): PhotoSource {
  React.useSyncExternalStore(source.subscribe, source.version, () => 0);
  return source;
}

export interface Selection {
  chosen: ReadonlyMap<string, PhotoAsset>;
  /** Photos are being chosen, even if none is yet. */
  on: boolean;
  /** From what is chosen at that moment to what is chosen next. */
  set: (next: (was: ReadonlyMap<string, PhotoAsset>) => Map<string, PhotoAsset>, on?: boolean) => void;
  clear: () => void;
  /** Differs after each `clear`: what was still being gathered before it is no longer wanted. */
  round: () => number;
}
export function useSelection(): Selection {
  const [s, setS] = React.useState<{ chosen: ReadonlyMap<string, PhotoAsset>; on: boolean }>({ chosen: new Map(), on: false });
  const rounds = React.useRef(0);
  const set = React.useCallback<Selection["set"]>((next, on) => setS((was) => {
    const chosen = next(was.chosen);
    return { chosen, on: on ?? chosen.size > 0 };
  }), []);
  const clear = React.useCallback(() => {
    rounds.current++;
    setS({ chosen: new Map(), on: false });
  }, []);
  const round = React.useCallback(() => rounds.current, []);
  return React.useMemo(() => ({ ...s, set, clear, round }), [s, set, clear, round]);
}

export interface GridHandle {
  /** Brings a photo onto the screen and the focus to it. */
  show: (place: GridPlace, focus?: boolean) => void;
  /** To a month. */
  goTo: (month: number) => void;
  /** To the last photo of all. */
  toEnd: () => void;
  /** Photos larger (-1) or smaller (1), around what is on the screen. */
  resize: (by: 1 | -1) => void;
}

const KEYS: Record<string, GridMove> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", Home: "rowStart", End: "rowEnd", PageUp: "pageUp", PageDown: "pageDown" };
/** The bars that stay at the top while the page scrolls under them. */
const TOPBAR = 104;
const headerId = (id: string) => `photos-${id}`;

/** Photos smaller than this have no marks of their own: there is no room for them. */
const BARE = 60;
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Photos in squares, however many there are: only the lines near the screen
 * are on the page. One stop for the Tab key; arrows go from photo to photo,
 * Enter opens one and Space chooses it. Two fingers, Ctrl and the wheel, or
 * + and - make them larger and smaller, around the photo that is under them.
 */
export const PhotoGrid = React.forwardRef<GridHandle, {
  orgId: string;
  source: PhotoSource;
  label: string;
  onOpen: (asset: PhotoAsset, place: GridPlace) => void;
  /** Left out: photos cannot be chosen. */
  selection?: Selection;
  /** The month at the top of the screen, as it changes. */
  onSection?: (month: number) => void;
  /** The width of the wall, and the size its photos have. */
  onSize?: (narrow: boolean, size: number) => void;
  /** What a screen reader says for a photo. */
  nameOf?: (asset: PhotoAsset) => string;
}>(function PhotoGrid({ orgId, source, label, onOpen, selection, onSection, onSize, nameOf = photoName }, handle) {
  useSource(source);
  const sections = source.sections();
  const box = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(0);
  const [seen, setSeen] = React.useState({ top: 0, bottom: 1200 });
  const [active, setPlace] = React.useState<Kept>({ place: { section: 0, index: 0 } });
  const setActive = React.useCallback((place: GridPlace) => setPlace(keep(source, place)), [source]);
  const [inside, setInside] = React.useState(false);
  const anchor = React.useRef<Kept | null>(null);
  const focusNext = React.useRef(false);
  const wall = useWall();
  const narrow = isNarrow(width || 716);
  const size = sizeOf(wall, narrow);
  const layout = React.useMemo(() => layoutOf(sections, width || 716, size), [sections, width, size]);
  // What is read ahead, above and below: less of small photos, which are many to a line.
  const ahead = layout.tile < 90 ? 200 : 600;

  // ── what is on the screen ──
  // While fingers scale the wall: by how much, and around which point of it.
  const scaled = React.useRef({ by: 1, x: 0, y: 0 });
  /** The wall's top on the screen, as if it were not scaled. */
  const topOf = React.useCallback(() => box.current!.getBoundingClientRect().top - scaled.current.y * (1 - scaled.current.by), []);
  const look = React.useCallback(() => {
    if (!box.current) return;
    const { by, y } = scaled.current;
    const top = y - (topOf() + y) / by;
    // In steps, so that not every pixel of a scroll draws the page again.
    const step = 200;
    const now = { top: Math.floor(top / step) * step - ahead, bottom: Math.ceil((top + window.innerHeight / by) / step) * step + ahead };
    setSeen((was) => (was.top === now.top && was.bottom === now.bottom ? was : now));
  }, [ahead, topOf]);
  React.useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      setWidth(el.clientWidth);
      look();
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    watch.observe(document.body);
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => ((frame = 0), look()));
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [look]);

  // A photo keeps its place on the screen when the window gets wider or narrower.
  const before = React.useRef<{ layout: GridLayout; width: number } | null>(null);
  React.useLayoutEffect(() => {
    const was = before.current;
    before.current = { layout, width };
    if (!was || was.width === width || !was.width || !box.current || was.layout.tops.length !== layout.tops.length) return;
    const top = -box.current.getBoundingClientRect().top;
    if (top <= 0) return;
    const i = sectionAt(was.layout, top);
    const end = (l: GridLayout) => l.tops[i + 1] ?? l.height;
    const share = (top - was.layout.tops[i]!) / Math.max(1, end(was.layout) - was.layout.tops[i]!);
    window.scrollBy(0, layout.tops[i]! + share * (end(layout) - layout.tops[i]!) - top);
  }, [layout, width]);

  const rows = rowsBetween(sections, layout, seen.top, seen.bottom);
  // The photo, not the square: others may have come or gone before it.
  const here = clampPlace(sections.map((s) => s.count), placeOf(source, active));
  // The line with the focus stays on the page, or the focus would be lost with it.
  if (inside && here && !rows.some((r) => r.section === here.section && here.index >= r.from && here.index < r.to)) rows.push(rowAt(sections, layout, here.section, Math.floor(here.index / layout.columns)));

  // Read once the scrolling rests for a moment: a jump over ten years does not read ten years.
  const wants = rows.filter((r) => r.to > 0).map((r) => `${r.section}:${r.from}:${r.to}`).join(" ");
  const version = source.version();
  React.useEffect(() => {
    const t = setTimeout(() => {
      const parts = new Map<number, { from: number; to: number }>();
      for (const w of wants.split(" ").filter(Boolean)) {
        const [s, from, to] = w.split(":").map(Number) as [number, number, number];
        const was = parts.get(s);
        parts.set(s, was ? { from: Math.min(was.from, from), to: Math.max(was.to, to) } : { from, to });
      }
      source.look([...parts].map(([section, part]) => ({ section, ...part })));
    }, 60);
    return () => clearTimeout(t);
  }, [source, wants, version]);

  // The last photo of the line: a month that starts in the middle of it is the one that was gone to.
  const atTop = sections.length ? placeAt(sections, layout, Infinity, Math.max(0, seen.top + ahead + 200 + TOPBAR)) : null;
  const topSection = !atTop ? 0 : source instanceof JoinedSource ? source.within(atTop.index).section : atTop.section;
  const told = React.useRef(onSection);
  told.current = onSection;
  // Several short months can share a line: while the page rests where a month was gone to, it is that one.
  const gone = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (gone.current !== null && Math.abs(window.scrollY - gone.current) < 2) return;
    gone.current = null;
    told.current?.(topSection);
  }, [topSection]);

  // ── moving ──
  const scrollTo = React.useCallback(
    (top: number, height: number) => {
      const from = box.current!.getBoundingClientRect().top + window.scrollY + top;
      const room = { top: window.scrollY + TOPBAR + 8, bottom: window.scrollY + window.innerHeight - 88 };
      if (from < room.top) window.scrollTo({ top: from - TOPBAR - 8 });
      else if (from + height > room.bottom) window.scrollTo({ top: from + height - window.innerHeight + 88 });
    },
    [],
  );
  const show = React.useCallback(
    (p: GridPlace, focus = true) => {
      setActive(p);
      if (focus) {
        focusNext.current = true;
        setInside(true);
      }
      const row = rowAt(sections, layout, p.section, Math.floor(p.index / layout.columns));
      const first = row.row === 0 && sections[p.section]!.label !== null;
      scrollTo(first ? row.top - HEADING : row.top, layout.tile + (first ? HEADING : 0));
    },
    [sections, layout, scrollTo],
  );
  React.useImperativeHandle(
    handle,
    () => ({
      show,
      goTo: (month) => {
        const place = source instanceof JoinedSource ? { section: 0, index: source.startOf(month) } : { section: month, index: 0 };
        const top = source instanceof JoinedSource ? cornerOf(sections, layout, place).y : (layout.tops[month] ?? 0);
        window.scrollTo({ top: box.current!.getBoundingClientRect().top + window.scrollY + top - TOPBAR });
        gone.current = window.scrollY;
        told.current?.(month);
        setActive(place);
      },
      toEnd: () => {
        const last = sections.length - 1;
        if (last >= 0 && sections[last]!.count) show({ section: last, index: sections[last]!.count - 1 }, false);
      },
      resize: (by) => zoom.current.step(by),
    }),
    [show, layout, sections, setActive, source],
  );
  React.useLayoutEffect(() => {
    if (!focusNext.current) return;
    const el = box.current?.querySelector<HTMLElement>('[data-active="true"]');
    if (!el) return;
    focusNext.current = false;
    el.focus({ preventScroll: true });
  });

  // ── larger and smaller ──
  const widths = React.useMemo(() => Array.from({ length: SIZES }, (_, i) => fitOf(width || 716, i).tile), [width]);
  /** What stays where it is: a point of a photo, and where on the screen it is held. */
  const held = React.useRef<{ kept: Kept; in: { x: number; y: number }; at: { x: number; y: number }; pinch: Pinch } | null>(null);
  const resting = React.useRef<(() => void) | null>(null);
  const draw = () => {
    const h = held.current;
    const el = box.current;
    if (!h || !el) return;
    const by = still() ? 1 : drawn(h.pinch, widths);
    const corner = cornerOf(sections, layout, placeOf(source, h.kept));
    scaled.current = { by, x: corner.x + h.in.x * layout.tile, y: corner.y + h.in.y * layout.tile };
    el.style.transformOrigin = `${scaled.current.x}px ${scaled.current.y}px`;
    const left = el.parentElement!.getBoundingClientRect().left + el.offsetLeft;
    el.style.transform = still() ? "" : `translateX(${h.at.x - left - scaled.current.x}px) scale(${by})`;
    look();
  };
  const zoom = React.useRef({
    hold: (_x: number, _y: number, _place?: GridPlace) => {},
    by: (_by: number, _x: number, _y: number) => {},
    rest: () => {},
    step: (_by: 1 | -1) => {},
  });
  zoom.current = {
    /** Takes the photo under a point. */
    hold: (x, y, place) => {
      resting.current?.();
      const r = box.current!.getBoundingClientRect();
      const p = place ?? placeAt(sections, layout, x - r.left, y - r.top);
      if (!p) return;
      const corner = cornerOf(sections, layout, p);
      const part = (v: number) => Math.max(0, Math.min(1, v / layout.tile));
      const within = { x: part(x - r.left - corner.x), y: part(y - r.top - corner.y) };
      held.current = { kept: keep(source, p), in: within, at: { x: r.left + corner.x + within.x * layout.tile, y: r.top + corner.y + within.y * layout.tile }, pinch: { size, scale: 1 } };
      box.current!.parentElement!.style.overflowX = "clip";
    },
    by: (by, x, y) => {
      const h = held.current;
      if (!h) return;
      const was = h.pinch.size;
      h.pinch = pinched(h.pinch, by, widths);
      window.scrollBy(0, h.at.y - y);
      h.at = { x, y };
      if (h.pinch.size !== was) setSize(narrow, h.pinch.size);
      else draw();
    },
    /** The fingers are gone: on to the size that was meant, and still. */
    rest: () => {
      const h = held.current;
      if (!h) return;
      const to = settled(h.pinch, widths);
      if (to !== h.pinch.size) {
        h.pinch = { size: to, scale: (drawn(h.pinch, widths) * widths[h.pinch.size]!) / widths[to]! };
        settling.current = true;
        setSize(narrow, to);
      } else settle();
    },
    step: (by) => {
      const to = size + by;
      if (to < 0 || to >= SIZES || held.current || !box.current) return;
      const top = box.current.getBoundingClientRect().top;
      const here = box.current.querySelector<HTMLElement>('[data-active="true"]')?.getBoundingClientRect();
      const seen = here && here.top >= TOPBAR && here.bottom <= window.innerHeight ? here : null;
      // Around the photo with the focus; at the very top around the first, so that it stays there; else around the middle.
      if (seen && inside) zoom.current.hold(seen.left + seen.width / 2, seen.top + seen.height / 2);
      else if (top >= 0) zoom.current.hold(box.current.getBoundingClientRect().left, top + 1);
      else zoom.current.hold(box.current.getBoundingClientRect().left + width / 2, window.innerHeight / 2);
      const h = held.current as { pinch: Pinch } | null;
      if (!h) return;
      h.pinch = { size: to, scale: widths[size]! / widths[to]! };
      settling.current = true;
      setSize(narrow, to);
    },
  };
  const settling = React.useRef(false);
  const settle = () => {
    const el = box.current!;
    const from = el.style.transform;
    held.current = null;
    settling.current = false;
    const end = () => {
      if (resting.current !== end) return;
      resting.current = null;
      going?.cancel();
      scaled.current = { by: 1, x: 0, y: 0 };
      if (box.current) box.current.parentElement!.style.overflowX = "";
      look();
    };
    el.style.transform = "";
    const going = from ? el.animate([{ transform: from }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" }) : null;
    resting.current = end;
    if (going) going.onfinish = end;
    else end();
  };
  // Another size: the photo that is held is put back under the fingers before anything is painted.
  React.useLayoutEffect(() => {
    const h = held.current;
    if (!h || h.pinch.size !== size) return;
    const corner = cornerOf(sections, layout, placeOf(source, h.kept));
    window.scrollBy(0, topOf() + corner.y + h.in.y * layout.tile - h.at.y);
    draw();
    if (settling.current) settle();
  }, [layout]);
  const sized = React.useRef(onSize);
  sized.current = onSize;
  React.useEffect(() => void (width && sized.current?.(narrow, size)), [width, narrow, size]);

  // Not passive: over the photos, two fingers and Ctrl with the wheel are for the photos and not for the page.
  React.useEffect(() => {
    const el = box.current!;
    let last: number | null = null;
    const between = (t: TouchList) => ({ x: (t[0]!.clientX + t[1]!.clientX) / 2, y: (t[0]!.clientY + t[1]!.clientY) / 2, apart: Math.max(1, Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY)) });
    // A finger's events go to the square it came down on, also once that is no longer on the page: so they are heard there.
    let under: EventTarget[] = [];
    const leave = () => {
      last = null;
      for (const t of under) for (const [what, fn] of [["touchmove", moved], ["touchend", up], ["touchcancel", up]] as const) t.removeEventListener(what, fn as EventListener);
      under = [];
    };
    const down = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      leave();
      under = [...new Set([...e.touches].map((t) => t.target))];
      for (const t of under) for (const [what, fn] of [["touchmove", moved], ["touchend", up], ["touchcancel", up]] as const) t.addEventListener(what, fn as EventListener, { passive: false });
      const m = between(e.touches);
      last = m.apart;
      zoom.current.hold(m.x, m.y);
    };
    const moved = (e: TouchEvent) => {
      if (last === null || e.touches.length < 2) return;
      if (e.cancelable) e.preventDefault();
      const m = between(e.touches);
      zoom.current.by(m.apart / last, m.x, m.y);
      last = m.apart;
    };
    const up = (e: TouchEvent) => {
      if (last === null || e.touches.length > 1) return;
      leave();
      zoom.current.rest();
    };
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      if (quiet === undefined) zoom.current.hold(e.clientX, e.clientY);
      clearTimeout(quiet);
      // A notch of a mouse's wheel is 100 or more, and is a whole step; a touchpad sends many small ones.
      zoom.current.by(Math.exp(-Math.max(-60, Math.min(60, e.deltaMode ? e.deltaY * 30 : e.deltaY)) / 120), e.clientX, e.clientY);
      quiet = setTimeout(() => ((quiet = undefined), zoom.current.rest()), 140);
    };
    // Safari on a Mac has its own word for a pinch on the touchpad; there it would scale the page.
    const own = (e: Event) => e.preventDefault();
    el.addEventListener("touchstart", down, { passive: false });
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", own);
    return () => {
      clearTimeout(quiet);
      leave();
      el.removeEventListener("touchstart", down);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", own);
    };
  }, []);

  // ── choosing ──
  // Those that are no longer in the list are not chosen any more.
  const chosen = selection?.chosen;
  const put = selection?.set;
  React.useEffect(() => {
    if (!chosen?.size || !put || source.status() !== "ready") return;
    const there = new Set(source.all().map((a) => a.id));
    if ([...chosen.keys()].every((id) => there.has(id))) return;
    put((was) => new Map([...was].filter(([id]) => there.has(id))), true);
  }, [chosen, put, source, version]);
  const choose = React.useCallback(
    async (parts: { section: number; from: number; to: number }[], on: boolean) => {
      if (!selection) return;
      const round = selection.round();
      const missing = parts.filter((p) => Array.from({ length: p.to - p.from }, (_, i) => p.from + i).some((index) => !source.at({ section: p.section, index })));
      if (missing.length) await Promise.all(missing.map((p) => source.ensure(p.section, p.to, p.from))).catch(() => undefined);
      // Stopped, or another list, while these were read.
      if (round !== selection.round()) return;
      const these = parts.flatMap((p) => Array.from({ length: p.to - p.from }, (_, i) => source.at({ section: p.section, index: p.from + i })).filter((a) => a !== undefined));
      selection.set((was) => {
        const next = new Map(was);
        for (const a of these) {
          if (on) next.set(a.id, a);
          else next.delete(a.id);
        }
        return next;
      });
    },
    [selection, source],
  );
  const toggle = React.useCallback(
    (p: GridPlace, range: boolean) => {
      const a = source.at(p);
      if (!a || !selection) return;
      const from = range && anchor.current ? placeOf(source, anchor.current) : null;
      if (from && sections[from.section]) void choose(stretch(sections, from, p), true);
      else void choose([{ section: p.section, from: p.index, to: p.index + 1 }], !selection.chosen.has(a.id));
      anchor.current = keep(source, p);
      setActive(p);
    },
    [choose, sections, selection, setActive, source],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!here || !(e.target as HTMLElement).closest("[data-photo]")) return;
    const how = e.ctrlKey || e.metaKey ? ({ Home: "first", End: "last" } as Record<string, GridMove>)[e.key] : KEYS[e.key];
    if (how) {
      e.preventDefault();
      const to = move(sections, layout.columns, here, how, Math.max(1, Math.floor((window.innerHeight - 160) / (layout.tile + layout.gap))));
      if (e.shiftKey && selection) {
        const kept = anchor.current && placeOf(source, anchor.current);
        const from = kept && sections[kept.section] ? kept : here;
        anchor.current = keep(source, from);
        void choose(stretch(sections, from, to), true);
      }
      show(to);
    } else if (!e.ctrlKey && !e.metaKey && (e.key === "+" || e.key === "=" || e.key === "-")) {
      e.preventDefault();
      zoom.current.step(e.key === "-" ? 1 : -1);
    } else if (e.key === " " && selection) {
      e.preventDefault();
      toggle(here, e.shiftKey);
    } else if (e.key === "Escape" && selection?.on) {
      e.preventDefault();
      selection.clear();
    }
  };

  const live = React.useRef({ toggle, onOpen, choosing: false });
  live.current = { toggle, onOpen, choosing: selection?.on ?? false };
  const press = React.useCallback((a: PhotoAsset, p: GridPlace, e: { shiftKey: boolean }, tick: boolean) => {
    if (tick || live.current.choosing || e.shiftKey) live.current.toggle(p, e.shiftKey);
    else {
      setActive(p);
      live.current.onOpen(a, p);
    }
  }, []);

  return (
    <div data-wall className="max-sm:-mx-4">
      <div
        ref={box}
        role="grid"
        aria-label={label}
        aria-colcount={layout.columns}
        aria-multiselectable={selection ? true : undefined}
        className="relative select-none [overflow-anchor:none] [touch-action:pan-x_pan-y]"
        style={{ height: layout.height }}
        onKeyDown={onKeyDown}
        onFocus={() => setInside(true)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setInside(false)}
      >
        {rows.map((r) =>
          r.row < 0 ? (
            <Heading key={`${sections[r.section]!.id}/h`} id={sections[r.section]!.id} top={r.top} label={sections[r.section]!.label!} count={sections[r.section]!.count} columns={layout.columns} broken={source.broken(r.section)} onRetry={() => source.retry()} {...(selection?.on ? { all: allChosen(source, r.section, sections[r.section]!.count, selection.chosen), onAll: (on: boolean) => void choose([{ section: r.section, from: 0, to: sections[r.section]!.count }], on) } : {})} />
          ) : (
            <div key={`${sections[r.section]!.id}/${r.row}`} role="row" className="absolute left-0 flex w-full" style={{ top: r.top, height: layout.tile, gap: layout.gap }}>
              {Array.from({ length: r.to - r.from }, (_, i) => {
                const place = { section: r.section, index: r.from + i };
                const a = source.at(place);
                return <Tile key={place.index} orgId={orgId} asset={a} section={place.section} index={place.index} size={layout.tile} active={here?.section === place.section && here.index === place.index} chosen={a ? selection?.chosen.has(a.id) ?? false : false} choosing={selection?.on ?? false} canChoose={Boolean(selection)} broken={source.broken(r.section, place.index)} press={press} nameOf={nameOf} />;
              })}
            </div>
          ),
        )}
      </div>
    </div>
  );
});

/** A place, and the photo that was in it. */
interface Kept {
  id?: string;
  place: GridPlace;
}
const keep = (source: PhotoSource, place: GridPlace): Kept => {
  const id = source.at(place)?.id;
  return id ? { id, place } : { place };
};
function placeOf(source: PhotoSource, k: Kept): GridPlace {
  if (!k.id || source.at(k.place)?.id === k.id) return k.place;
  return source.find(k.id) ?? k.place;
}

function clampPlace(counts: number[], p: GridPlace): GridPlace | null {
  if (counts[p.section]) return { section: p.section, index: Math.min(p.index, counts[p.section]! - 1) };
  const first = counts.findIndex((n) => n > 0);
  return first < 0 ? null : { section: first, index: 0 };
}

function allChosen(source: PhotoSource, section: number, count: number, chosen: ReadonlyMap<string, PhotoAsset>): boolean {
  if (chosen.size < count) return false;
  for (let index = 0; index < count; index++) {
    const a = source.at({ section, index });
    if (!a || !chosen.has(a.id)) return false;
  }
  return true;
}

function Heading({ id, top, label, count, columns, broken, onRetry, all, onAll }: { id: string; top: number; label: string; count: number; columns: number; broken: boolean; onRetry: () => void; all?: boolean; onAll?: (on: boolean) => void }) {
  return (
    <div role="row" className="absolute left-0 flex w-full items-end gap-3 pb-2 max-sm:px-4" style={{ top, height: HEADING }}>
      <div role="rowheader" aria-colspan={columns} className="flex min-w-0 items-baseline gap-2">
        <h2 id={headerId(id)} className="truncate text-sm font-semibold">
          {label}
        </h2>
        <span className="text-xs tabular-nums text-muted-foreground">
          {count.toLocaleString("en-US")}
          <span className="sr-only"> photos</span>
        </span>
      </div>
      {(broken || onAll) && (
        <div role="gridcell" className="flex gap-1">
          {broken && (
            <Button variant="outline" size="sm" className="h-7" onClick={onRetry}>
              Could not load. Try again
            </Button>
          )}
          {onAll && (
            <Button variant="ghost" size="sm" className="h-7" onClick={() => onAll(!all)}>
              {all ? "Choose none" : "Choose all"}
              <span className="sr-only"> of {label}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const Tile = React.memo(function Tile({ orgId, asset, section, index, size, active, chosen, choosing, canChoose, broken, press, nameOf }: { nameOf: (asset: PhotoAsset) => string; orgId: string; asset: PhotoAsset | undefined; section: number; index: number; size: number; active: boolean; chosen: boolean; choosing: boolean; canChoose: boolean; broken: boolean; press: (a: PhotoAsset, p: GridPlace, e: { shiftKey: boolean }, tick: boolean) => void }) {
  const place = { section, index };
  const tone = asset ? copiesTone(asset.copies) : "ok";
  const bare = useBare(asset);
  return (
    <div role="gridcell" aria-selected={canChoose ? chosen : undefined} className="group relative shrink-0" style={{ width: size, height: size }}>
      <button
        type="button"
        data-photo={asset?.id ?? ""}
        data-active={active}
        tabIndex={active ? 0 : -1}
        aria-label={asset ? `${nameOf(asset)}${bare ? ", not encrypted" : ""}${asset.thumbnail === "pending" ? ", getting ready" : ""}` : broken ? "Could not load this photo" : "Loading"}
        aria-disabled={asset ? undefined : true}
        onClick={(e) => asset && press(asset, place, e, false)}
        className="absolute inset-0 overflow-hidden bg-muted outline-none data-[away]:opacity-0 [&>*]:pointer-events-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {asset ? (
          asset.thumbnail === "pending" ? (
            size < BARE ? null : <span className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden />
              Getting ready
            </span>
          ) : (
            <PhotoImage orgId={orgId} assetId={asset.id} version={pictureOf(asset)} fileId={asset.encrypted?.fileId} alt="" className={cn("h-full w-full transition-transform duration-150", chosen && "scale-[0.86] rounded-md")} />
          )
        ) : (
          broken && <ImageOff className="mx-auto h-4 w-4 text-muted-foreground" aria-hidden />
        )}
        {asset && size >= BARE && (
          <span aria-hidden className="pointer-events-none absolute inset-0">
            <span className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 p-1.5">
              <span className="flex gap-1">{bare && <span className="rounded bg-warning p-0.5 text-warning-foreground"><LockOpen className="h-3 w-3" /></span>}{asset.favourite && <Heart className="h-4 w-4 fill-on-photo text-on-photo drop-shadow-[0_0_2px_rgba(0,0,0,.8)]" />}</span>
              {tone !== "ok" && (
                <span className={cn("flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", tone === "bad" ? "bg-destructive text-destructive-foreground" : "bg-on-photo text-destructive-on-photo")}>
                  {tone === "bad" ? <ShieldX className="h-3 w-3" /> : <ShieldAlert className="h-3 w-3" />}
                  {copiesLabel(asset.copies).replace(/ cop(y|ies)$/, "")}
                </span>
              )}
            </span>
            <span className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded text-xs font-medium text-scrim-foreground">
              {asset.stack && (
                <span className="flex items-center gap-0.5 rounded bg-scrim px-1 py-0.5">
                  <Layers className="h-3 w-3" />
                  {asset.stack.count}
                </span>
              )}
              {asset.playback !== null ? (
                <span className="flex items-center gap-0.5 rounded bg-scrim px-1 py-0.5 tabular-nums">
                  <Play className="h-3 w-3 fill-current" />
                  {lengthOf(asset.durationMs)}
                </span>
              ) : (
                asset.motion && (
                  <span className="rounded bg-scrim p-0.5">
                    <Zap className="h-3 w-3" />
                  </span>
                )
              )}
            </span>
          </span>
        )}
      </button>
      {asset && canChoose && size < BARE && chosen && <Check className="pointer-events-none absolute left-0.5 top-0.5 z-10 h-3 w-3 rounded-full bg-primary text-primary-foreground" strokeWidth={3} aria-hidden />}
      {asset && canChoose && size >= BARE && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`${chosen ? "Do not choose" : "Choose"} ${nameOf(asset)}`}
          aria-pressed={chosen}
          onClick={(e) => press(asset, place, e, true)}
          className={cn("absolute left-0 top-0 z-10 flex h-9 w-9 items-start justify-start p-1.5", choosing || chosen ? "opacity-100" : "opacity-0 group-hover:opacity-100 [@media(hover:none)]:hidden")}
        >
          <span className={cn("flex h-5 w-5 items-center justify-center rounded-full border-2 border-on-photo shadow-[0_0_3px_rgba(0,0,0,.6)]", chosen ? "bg-primary text-primary-foreground" : "bg-scrim")}>{chosen && <Check className="h-3 w-3" strokeWidth={3} aria-hidden />}</span>
        </button>
      )}
    </div>
  );
});

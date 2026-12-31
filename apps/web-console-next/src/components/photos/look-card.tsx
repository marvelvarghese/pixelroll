"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ArrowDownToLine, ArrowUpToLine, Heart, Video } from "lucide-react";
import { cn } from "@/lib/cn";
import { ONLY, REACHES, type Only, type Reach } from "./looks";
import { setWall, useWall } from "./wall";

// The small card that comes in from the left, over the photos: how far back to
// look, which photos, and at which end the newest is. A press on the date
// brings it, and on a touch screen a drag from the left does, which it follows.

/** How wide the way is that it comes, and the strip at the edge that belongs to the browser's own Back. */
const WAY = 232;
const EDGE = 24;
const FROM = 150;
const ICONS: Record<Only, typeof Heart> = { favourites: Heart, videos: Video };
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface LookCard {
  open: () => void;
  /** Where the photos are: they sink back behind the card, and a drag over them brings it. */
  behind: React.RefObject<HTMLDivElement | null>;
  element: React.ReactNode;
}

export function useLookCard({ reach, only, offered, onReach, onOnly }: { reach: Reach; only: readonly Only[]; offered: readonly Only[]; onReach: (r: Reach) => void; onOnly: (o: Only[]) => void }): LookCard {
  const [on, setOn] = React.useState(false);
  const behind = React.useRef<HTMLDivElement>(null);
  const card = React.useRef<HTMLDivElement>(null);
  /** How far in it is, from 0 to 1. */
  const p = React.useRef(0);
  const dragged = React.useRef(false);
  const running = React.useRef(0);

  const draw = React.useCallback((to: number) => {
    p.current = to;
    const q = Math.max(0, Math.min(1, to));
    if (card.current) card.current.style.transform = still() || to === 1 ? "none" : `translateX(${(to - 1) * WAY}px)`;
    const wall = behind.current?.querySelector<HTMLElement>("[data-wall]");
    if (!wall) return;
    if (q === 0 || still()) {
      for (const k of ["transform", "transformOrigin", "clipPath", "opacity"] as const) wall.style[k] = "";
      return;
    }
    const r = wall.parentElement!.getBoundingClientRect();
    const [top, bottom] = [wall.offsetTop + r.top, wall.offsetTop + r.top + wall.offsetHeight];
    wall.style.transformOrigin = `50% ${window.innerHeight / 2 - top}px`;
    wall.style.transform = `translateX(${q * 22}px) scale(${1 - q * 0.085})`;
    wall.style.clipPath = `inset(${Math.max(0, 104 - top)}px 0 ${Math.max(0, bottom - window.innerHeight)}px 0 round ${q * 24}px)`;
    wall.style.opacity = String(1 - q * 0.35);
  }, []);

  /** Goes on to one end, from where it is and as fast as it is. */
  const go = React.useCallback(
    (to: 0 | 1, speed = 0) => {
      const run = ++running.current;
      const done = () => {
        draw(to);
        if (to === 0) setOn(false);
        else card.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
      };
      if (still()) return done();
      // A spring that does not swing over, in small steps of time.
      let [x, v, last] = [p.current, speed, performance.now()];
      const frame = (now: number) => {
        if (run !== running.current) return;
        for (let left = Math.min(64, now - last) / 1000; left > 0; left -= 0.004) {
          const dt = Math.min(left, 0.004);
          v += (420 * (to - x) - 36 * v) * dt;
          x += v * dt;
        }
        last = now;
        if (Math.abs(to - x) < 0.002 && Math.abs(v) < 0.05) return done();
        draw(x);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    },
    [draw],
  );

  // An entry of its own in the browser's history, so that Back closes the card and stays on the page.
  const entry = React.useRef<string | null>(null);
  const open = React.useCallback(() => {
    if (entry.current === null) {
      // Coming back to this entry must not scroll: the photos may have turned round behind the card.
      window.history.scrollRestoration = "manual";
      window.history.pushState(null, "", window.location.href);
      entry.current = window.location.href;
    }
    setOn(true);
  }, []);
  const close = React.useCallback(
    (speed?: number) => {
      const same = entry.current === window.location.href;
      const had = entry.current !== null;
      entry.current = null;
      // With another choice of photos the entry stays: Back then leads to the choice before.
      if (had && same) window.history.back();
      else window.history.scrollRestoration = "auto";
      go(0, speed);
    },
    [go],
  );
  React.useEffect(() => {
    if (!on) return;
    const back = () => {
      if (entry.current === null) return;
      entry.current = null;
      go(0);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [on, go]);
  React.useEffect(() => {
    const scrolls = () => void (window.history.scrollRestoration = "auto");
    window.addEventListener("popstate", scrolls);
    return () => (window.removeEventListener("popstate", scrolls), scrolls());
  }, []);
  // It came by a press: it moves in once it is on the page. By a drag it is where the finger is.
  const arrived = () => {
    draw(p.current);
    if (!dragged.current) go(1);
  };
  React.useEffect(() => () => void running.current++, []);

  const api = React.useRef({ open, close, go, draw });
  api.current = { open, close, go, draw };
  React.useEffect(() => {
    const el = behind.current;
    if (!el) return;
    let start: { x: number; y: number; t: number } | null = null;
    let on = false;
    let last = { x: 0, t: 0, v: 0 };
    let target: EventTarget | null = null;
    const end = (e: TouchEvent) => {
      if (on) {
        const meant = e.type === "touchend" && (last.v > 1.4 || (p.current > 0.5 && last.v > -1.4));
        if (meant) api.current.go(1, last.v);
        else api.current.close(last.v);
      }
      dragged.current = false;
      drop();
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t || e.touches.length > 1) return on ? end(e) : drop();
      const [dx, dy] = [t.clientX - start.x, t.clientY - start.y];
      if (!on) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (dx <= 0 || Math.abs(dy) >= dx || !e.cancelable) return drop();
        on = true;
        dragged.current = true;
        p.current = 0;
        start.x = t.clientX;
        api.current.open();
      }
      e.preventDefault();
      const now = performance.now();
      const at = (t.clientX - start.x) / WAY;
      const dt = Math.max(1, now - last.t) / 1000;
      last = { x: at, t: now, v: last.t ? last.v * 0.6 + ((at - last.x) / dt) * 0.4 : 0 };
      // Beyond its place it gives a little.
      api.current.draw(at > 1 ? 1 + (at - 1) * 0.15 : Math.max(0, at));
    };
    const drop = () => {
      start = null;
      on = false;
      last = { x: 0, t: 0, v: 0 };
      target?.removeEventListener("touchmove", move as EventListener);
      target?.removeEventListener("touchend", end as EventListener);
      target?.removeEventListener("touchcancel", end as EventListener);
      target = null;
    };
    const down = (e: TouchEvent) => {
      const t = e.touches[0]!;
      if (e.touches.length > 1 || t.clientX < EDGE || t.clientX > FROM || !(e.target as HTMLElement).closest("[data-wall]") || el.querySelector("[data-choosing]")) return drop();
      drop();
      start = { x: t.clientX, y: t.clientY, t: performance.now() };
      target = e.target;
      // On what the finger came down on: that may leave the page while it moves.
      target!.addEventListener("touchmove", move as EventListener, { passive: false });
      target!.addEventListener("touchend", end as EventListener);
      target!.addEventListener("touchcancel", end as EventListener);
    };
    el.addEventListener("touchstart", down, { passive: true });
    return () => {
      drop();
      el.removeEventListener("touchstart", down);
    };
  }, []);

  const element = (
    <DialogPrimitive.Root open={on} onOpenChange={(to) => !to && close()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40" />
        <DialogPrimitive.Content
          ref={card}
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            arrived();
          }}
          // Back to the date. After another choice it may be another button, in the same place.
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            behind.current?.querySelector<HTMLElement>("[data-look]")?.focus({ preventScroll: true });
          }}
          style={{ transform: `translateX(-${WAY}px)` }}
          className="fixed left-3 top-1/2 z-50 -mt-40 w-52 rounded-3xl border bg-popover/95 p-2 text-popover-foreground shadow-xl outline-none backdrop-blur md:left-24"
        >
          <DialogPrimitive.Title className="sr-only">Years, months and filters</DialogPrimitive.Title>
          <Choice
            label="How far back"
            value={reach}
            options={REACHES}
            onChoose={(r) => {
              if (r === reach) return close();
              entry.current = null;
              window.history.scrollRestoration = "auto";
              go(0);
              onReach(r);
            }}
          />
          {offered.length > 0 && (
            <div role="group" aria-label="Only" className="mt-2 border-t pt-2">
              {ONLY.filter((o) => offered.includes(o.id)).map(({ id, label }) => {
                const Icon = ICONS[id];
                const lit = only.includes(id);
                return (
                  <button key={id} type="button" role="switch" aria-checked={lit} onClick={() => onOnly(lit ? only.filter((o) => o !== id) : [...only, id])} className={cn("mt-0.5 flex h-11 w-full items-center gap-3 rounded-2xl px-4 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", lit ? "bg-primary text-primary-foreground" : "hover:bg-accent")}>
                    <Icon className={cn("h-5 w-5", lit && id === "favourites" && "fill-current")} aria-hidden />
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          <SortBy className="mt-2 border-t px-2 pb-1 pt-3" />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
  return { open, behind, element };
}

/** One of several, as radio buttons are: one stop for the Tab key, and arrows go between them. */
function Choice<T extends string>({ label, value, options, onChoose }: { label: string; value: T; options: readonly { id: T; label: string }[]; onChoose: (v: T) => void }) {
  const box = React.useRef<HTMLDivElement>(null);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const all = [...box.current!.querySelectorAll<HTMLElement>("[role=radio]")];
    // The focus alone moves: choosing closes the card.
    all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus();
  };
  return (
    <div ref={box} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value} tabIndex={o.id === value ? 0 : -1} onClick={() => onChoose(o.id)} className={cn("flex h-11 w-full items-center rounded-2xl px-4 text-left text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring", o.id === value ? "bg-accent text-accent-foreground" : "hover:bg-accent/60")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** At which end the newest photo is. */
export function SortBy({ className, label = "Sort by: newest at the" }: { className?: string; label?: string }) {
  const { newestLast } = useWall();
  const id = React.useId();
  return (
    <div className={className}>
      <p id={id} className="mb-1.5 px-2 text-xs text-muted-foreground">
        {label}
      </p>
      <div role="group" aria-labelledby={id} className="grid grid-cols-2 gap-1">
        {([["Top", false, ArrowUpToLine], ["Bottom", true, ArrowDownToLine]] as const).map(([word, last, Icon]) => (
          <button key={word} type="button" aria-pressed={newestLast === last} onClick={() => setWall({ newestLast: last })} className={cn("flex h-10 items-center justify-center gap-1.5 rounded-xl text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", newestLast === last ? "bg-accent text-accent-foreground" : "hover:bg-accent/60")}>
            <Icon className="h-4 w-4" aria-hidden />
            {word}
          </button>
        ))}
      </div>
    </div>
  );
}

/** What is on the screen, and the way to the card. */
export function LookButton({ title, only, onOpen }: { title: string; only: string; onOpen: () => void }) {
  return (
    <button type="button" data-look aria-haspopup="dialog" onClick={onOpen} className="flex h-10 min-w-0 items-center gap-2.5 rounded-xl px-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
      <span aria-hidden className="h-6 w-1 shrink-0 rounded-full bg-primary" />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold leading-tight">{title}</span>
        {only && <span className="block truncate text-xs leading-tight text-muted-foreground">{only}</span>}
      </span>
      <span className="sr-only">. Years, months and filters</span>
    </button>
  );
}

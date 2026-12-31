"use client";

import * as React from "react";
import type { GridHandle } from "./photo-grid";
import type { PhotoSource } from "./photo-source";

/** Near enough to the end that one is looking at the newest. */
const NEAR = 240;
const atEnd = () => window.scrollY + window.innerHeight > document.documentElement.scrollHeight - NEAR;

/**
 * Where the photos begin: at the month that was asked for, or else at the
 * newest, wherever that is. Where the browser goes back to them, they are as
 * they were left. And who looks at the newest at the end goes on to see it
 * when another comes in.
 */
export function useBegin({ source, grid, shown, over, at, newestLast }: { source: PhotoSource; grid: React.RefObject<GridHandle | null>; /** The photos are on the page. */ shown: boolean; /** One of them is large, over them: the list goes to that one. */ over: boolean; at: string | null; newestLast: boolean }): void {
  const begun = React.useRef<{ source: PhotoSource; at: string | null } | null>(null);
  const left = React.useRef<{ source: PhotoSource; at: string | null; y: number } | null>(null);
  const back = React.useRef(false);
  const near = React.useRef(false);
  const total = source.sections().reduce((n, s) => n + s.count, 0);
  const ready = shown && source.status() === "ready" && total > 0;

  React.useEffect(() => {
    const onBack = () => void (back.current = true);
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);
  React.useEffect(() => {
    if (!ready) return;
    let y = window.scrollY;
    const note = () => {
      // Only who scrolls up leaves the end: the page may just have grown below.
      near.current = atEnd() || (near.current && window.scrollY >= y - 1);
      y = window.scrollY;
      if (begun.current) left.current = { ...begun.current, y: window.scrollY };
    };
    window.addEventListener("scroll", note, { passive: true });
    return () => {
      window.removeEventListener("scroll", note);
      begun.current = null;
    };
  }, [ready, source, at]);

  const counted = React.useRef(0);
  const toNewest = React.useCallback(() => {
    // The grid's own sections: it may show all months as one.
    if (newestLast) grid.current?.toEnd();
  }, [grid, newestLast]);
  // Something above comes in late, as a notice does: the newest stays in sight.
  React.useEffect(() => {
    if (!ready || !newestLast) return;
    const watch = new ResizeObserver(() => begun.current && near.current && toNewest());
    watch.observe(document.body);
    return () => watch.disconnect();
  }, [ready, newestLast, toNewest]);
  React.useEffect(() => {
    if (!ready || !grid.current) return;
    const sections = source.sections();
    if (begun.current?.source === source && begun.current.at === at) {
      if (newestLast && total > counted.current && near.current) toNewest();
      counted.current = total;
      back.current = false;
      return;
    }
    const again = begun.current !== null || left.current !== null;
    begun.current = { source, at };
    counted.current = total;
    const was = left.current;
    if (over) {
      back.current = false;
      return;
    }
    if (back.current && was && was.source === source && was.at === at) window.scrollTo(0, was.y);
    else if (at) {
      const month = sections.findIndex((s) => (newestLast ? s.id >= at : s.id.slice(0, at.length) <= at));
      if (month >= 0) grid.current.goTo(month);
      else toNewest();
    } else if (newestLast) toNewest();
    else if (again) window.scrollTo(0, 0);
    back.current = false;
    near.current = atEnd();
  });
}

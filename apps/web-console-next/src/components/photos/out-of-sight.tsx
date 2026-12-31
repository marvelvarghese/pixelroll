"use client";

import * as React from "react";
import { Lock } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";

/** How long locked photos stay on a screen that nobody touches. */
export const UNTOUCHED = 10 * 60_000;
const KEY = "pixelroll.locked.closed";
const TOUCHES = ["pointerdown", "pointermove", "keydown", "wheel", "touchmove"] as const;

const kept = {
  get closed(): boolean {
    try {
      return sessionStorage.getItem(KEY) === "1";
    } catch {
      return false;
    }
  },
  set closed(on: boolean) {
    try {
      if (on) sessionStorage.setItem(KEY, "1");
      else sessionStorage.removeItem(KEY);
    } catch {
      /* then it is closed for as long as the page is there */
    }
  },
};

/**
 * Shows its children until nobody has touched the page for ten minutes, or it
 * is left for another tab or app. Then they are gone from the page, and a
 * press brings them back; also after a reload, or where the browser opens its
 * old tabs again. This is no lock: who sits there can press it (PXD-J).
 */
export function OutOfSight({ head, children }: { /** The page around them, for when they are gone. */ head: React.ReactNode; children: React.ReactNode }) {
  const [closed, setClosed] = React.useState<boolean | null>(null);
  React.useLayoutEffect(() => setClosed(kept.closed), []);
  React.useEffect(() => {
    if (closed !== false) return;
    let touched = Date.now();
    const touch = () => (touched = Date.now());
    const close = () => {
      kept.closed = true;
      setClosed(true);
    };
    const hidden = () => document.visibilityState === "hidden" && close();
    // A computer that slept counts too, which one long timer would miss.
    const look = setInterval(() => Date.now() - touched >= UNTOUCHED && close(), 5_000);
    for (const t of TOUCHES) window.addEventListener(t, touch, { capture: true, passive: true });
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", close);
    return () => {
      clearInterval(look);
      for (const t of TOUCHES) window.removeEventListener(t, touch, { capture: true });
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", close);
    };
  }, [closed]);
  if (closed === null) return null;
  if (!closed) return <>{children}</>;
  return (
    <div className="space-y-4">
      {head}
      <EmptyState
        icon={Lock}
        title="Out of sight again"
        description="Locked photos close when the page is left, or after ten minutes without a touch."
        primaryAction={{
          label: "Show them",
          onClick: () => {
            kept.closed = false;
            setClosed(false);
          },
        }}
      />
    </div>
  );
}

"use client";

import * as React from "react";
import { Command as CommandIcon, Search } from "lucide-react";
import { usePalette } from "./command-palette";

/**
 * "Find…" search at the top of the sidebar — opens the ⌘K command palette
 * (search + navigation + actions). Mirrors Vercel's sidebar search field.
 */
export function SidebarFind({ onOpen, rail = false }: { onOpen?: () => void; /** As one of the rail's places. */ rail?: boolean } = {}) {
  const palette = usePalette();
  if (rail) {
    return (
      <button type="button" onClick={() => palette.open()} title="⌘K" className="flex w-full flex-col items-center gap-px rounded-lg px-1 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <CommandIcon className="h-5 w-5" aria-hidden />
        Find…
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        onOpen?.();
        palette.open();
      }}
      className="flex w-full items-center gap-2 rounded-full border border-input bg-background px-4 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Search className="h-4 w-4" />
      <span className="flex-1 text-left">Find…</span>
      <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">⌘K</kbd>
    </button>
  );
}

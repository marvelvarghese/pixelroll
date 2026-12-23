"use client";

import * as React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSource, type GridHandle } from "./photo-grid";
import type { PhotoSource } from "./photo-source";

export function useMonths(source: PhotoSource) {
  const grid = React.useRef<GridHandle>(null);
  const [at, setAt] = React.useState(0);
  React.useEffect(() => setAt(0), [source]);
  return { grid, at, setAt };
}

/** Says which month is on the screen, and goes to another. */
export function MonthPicker({ source, months }: { source: PhotoSource; months: ReturnType<typeof useMonths> }) {
  useSource(source);
  const sections = source.sections();
  const here = sections[months.at] ?? sections[0];
  if (!here || here.label === null) return null;
  return (
    <Select value={here.id} onValueChange={(id) => months.grid.current?.goTo(sections.findIndex((s) => s.id === id))}>
      <SelectTrigger aria-label="Go to a month" className="h-9 w-auto min-w-36 border-transparent bg-transparent px-2 font-medium hover:bg-accent">
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-80">
        {sections.map((s) => (
          <SelectItem key={s.id} value={s.id}>
            {s.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

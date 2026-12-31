// Where each photo of a long list is on the page. No React.
//
// Photos are squares of one size, so how high a month is follows from how many
// photos it has. A timeline of 50,000 has its full height before any of them is
// read, and nothing moves when they are.

export interface GridSection {
  id: string;
  /** Null: no heading, as in a list that is not by month. */
  label: string | null;
  count: number;
}

export interface GridLayout {
  columns: number;
  tile: number;
  gap: number;
  height: number;
  /** Where each section starts, from the top of the grid. */
  tops: number[];
}

export const HEADING = 52;
const BELOW = 20;

/** The five sizes a wall has, largest first: how many across on a phone, and how wide a photo is about elsewhere. */
export const SIZES = 5;
const ACROSS = [1, 3, 5, 9, 15];
const WIDE = [420, 264, 176, 112, 64];
export const isNarrow = (width: number): boolean => width < 600;
/** What a wall has until somebody chooses. */
export const firstSize = (width: number): number => (isNarrow(width) ? 1 : 2);

/** How many across, and the joint between them: a hair's breadth where photos are large, none where they are small. */
export function fitOf(width: number, size = firstSize(width)): { columns: number; gap: number; tile: number } {
  const i = Math.max(0, Math.min(SIZES - 1, size));
  const columns = isNarrow(width) ? ACROSS[i]! : Math.max(1, Math.floor(width / WIDE[i]!));
  const gap = width / columns < 120 ? 0 : 1;
  return { columns, gap, tile: Math.max(1, (width - gap * (columns - 1)) / columns) };
}

export function layoutOf(sections: GridSection[], width: number, size?: number): GridLayout {
  const { columns, gap, tile } = fitOf(width, size);
  const tops: number[] = [];
  let y = 0;
  for (const s of sections) {
    tops.push(y);
    y += sectionHeight(s, columns, tile + gap);
  }
  return { columns, tile, gap, height: y, tops };
}

const headingOf = (s: GridSection) => (s.label === null ? 0 : HEADING);
export const rowsOf = (s: GridSection, columns: number): number => Math.ceil(s.count / columns);
function sectionHeight(s: GridSection, columns: number, step: number): number {
  return headingOf(s) + rowsOf(s, columns) * step + (s.label === null ? 0 : BELOW);
}

/** A line of the grid: a month's heading (`row` -1), or photos `from` up to `to` of it. */
export interface GridRow {
  section: number;
  row: number;
  top: number;
  from: number;
  to: number;
}

export function rowAt(sections: GridSection[], l: GridLayout, section: number, row: number): GridRow {
  const s = sections[section]!;
  if (row < 0) return { section, row: -1, top: l.tops[section]!, from: 0, to: 0 };
  return { section, row, top: l.tops[section]! + headingOf(s) + row * (l.tile + l.gap), from: row * l.columns, to: Math.min(s.count, (row + 1) * l.columns) };
}

/** The section that holds this height: the last that starts at or above it. */
export function sectionAt(l: GridLayout, y: number): number {
  let [low, high] = [0, l.tops.length - 1];
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (l.tops[mid]! <= y) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** The photo at a point of the grid, or the nearest to it. */
export function placeAt(sections: GridSection[], l: GridLayout, x: number, y: number): GridPlace | null {
  if (!sections.length) return null;
  const section = sectionAt(l, y);
  const s = sections[section]!;
  if (!s.count) return step(sections, { section, index: 0 }, 1) ?? step(sections, { section, index: 0 }, -1);
  const row = Math.max(0, Math.min(rowsOf(s, l.columns) - 1, Math.floor((y - l.tops[section]! - headingOf(s)) / (l.tile + l.gap))));
  const column = Math.max(0, Math.min(l.columns - 1, Math.floor(x / (l.tile + l.gap))));
  return { section, index: Math.min(s.count - 1, row * l.columns + column) };
}

/** Where a photo is, from the grid's top left. */
export function cornerOf(sections: GridSection[], l: GridLayout, p: GridPlace): { x: number; y: number } {
  return { x: (p.index % l.columns) * (l.tile + l.gap), y: rowAt(sections, l, p.section, Math.floor(p.index / l.columns)).top };
}

/** The lines between two heights. */
export function rowsBetween(sections: GridSection[], l: GridLayout, top: number, bottom: number): GridRow[] {
  const out: GridRow[] = [];
  if (sections.length === 0) return out;
  for (let i = sectionAt(l, top); i < sections.length && l.tops[i]! < bottom; i++) {
    const s = sections[i]!;
    const start = l.tops[i]! + headingOf(s);
    if (s.label !== null && start > top) out.push(rowAt(sections, l, i, -1));
    const step = l.tile + l.gap;
    const last = Math.min(rowsOf(s, l.columns), Math.ceil((bottom - start) / step));
    for (let r = Math.max(0, Math.floor((top - start) / step)); r < last; r++) out.push(rowAt(sections, l, i, r));
  }
  return out;
}

export interface GridPlace {
  section: number;
  index: number;
}

export type GridMove = "left" | "right" | "up" | "down" | "rowStart" | "rowEnd" | "first" | "last" | "pageUp" | "pageDown";

const holding = (sections: GridSection[], from: number, by: 1 | -1): number | null => {
  for (let i = from; i >= 0 && i < sections.length; i += by) if (sections[i]!.count > 0) return i;
  return null;
};

/** The next photo or the one before, across months; null at the ends. */
export function step(sections: GridSection[], at: GridPlace, by: 1 | -1): GridPlace | null {
  const index = at.index + by;
  if (index >= 0 && index < (sections[at.section]?.count ?? 0)) return { section: at.section, index };
  const next = holding(sections, at.section + by, by);
  return next === null ? null : { section: next, index: by === 1 ? 0 : sections[next]!.count - 1 };
}

/** Where a key takes the focus. `page` is how many lines fit on the screen. */
export function move(sections: GridSection[], columns: number, at: GridPlace, how: GridMove, page = 4): GridPlace {
  const count = sections[at.section]?.count ?? 0;
  const column = at.index % columns;
  switch (how) {
    case "left":
      return step(sections, at, -1) ?? at;
    case "right":
      return step(sections, at, 1) ?? at;
    case "rowStart":
      return { ...at, index: at.index - column };
    case "rowEnd":
      return { ...at, index: Math.min(count - 1, at.index - column + columns - 1) };
    case "first": {
      const s = holding(sections, 0, 1);
      return s === null ? at : { section: s, index: 0 };
    }
    case "last": {
      const s = holding(sections, sections.length - 1, -1);
      return s === null ? at : { section: s, index: sections[s]!.count - 1 };
    }
    case "pageUp":
    case "pageDown": {
      let to = at;
      for (let i = 0; i < page; i++) to = move(sections, columns, to, how === "pageUp" ? "up" : "down");
      return to;
    }
    case "up": {
      if (at.index >= columns) return { ...at, index: at.index - columns };
      const s = holding(sections, at.section - 1, -1);
      if (s === null) return at;
      const n = sections[s]!.count;
      return { section: s, index: Math.min(n - 1, Math.floor((n - 1) / columns) * columns + column) };
    }
    case "down": {
      const lastRow = Math.floor((count - 1) / columns);
      if (Math.floor(at.index / columns) < lastRow) return { ...at, index: Math.min(count - 1, at.index + columns) };
      const s = holding(sections, at.section + 1, 1);
      return s === null ? at : { section: s, index: Math.min(sections[s]!.count - 1, column) };
    }
  }
}

/** Every photo from one to another, whichever comes first, as stretches of sections. */
export function stretch(sections: GridSection[], a: GridPlace, b: GridPlace): { section: number; from: number; to: number }[] {
  const [first, last] = a.section < b.section || (a.section === b.section && a.index <= b.index) ? [a, b] : [b, a];
  const out = [];
  for (let s = first.section; s <= last.section; s++) out.push({ section: s, from: s === first.section ? first.index : 0, to: s === last.section ? last.index + 1 : sections[s]!.count });
  return out.filter((x) => x.to > x.from);
}

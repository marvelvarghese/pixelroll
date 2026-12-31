"use client";

import * as React from "react";
import { firstSize, SIZES } from "./grid-layout";

// How a person likes their photos laid out, kept in this browser: the size,
// on a phone's width and on a wide one, whether months have their names, and
// at which end the newest is.

export interface Wall {
  narrow?: number;
  wide?: number;
  /** Each month under its name. Off at first, as in the apps: one wall. */
  names: boolean;
  /** Sort by: the newest photo at the end, as on an iPhone. At the top at first. */
  newestLast: boolean;
}

const KEY = "pixelroll.photos.wall";
const FIRST: Wall = { names: false, newestLast: false };

/** What was kept, as far as it makes sense. */
export function readWall(text: string | null): Wall {
  let kept: unknown;
  try {
    kept = JSON.parse(text ?? "null");
  } catch {
    return FIRST;
  }
  if (typeof kept !== "object" || kept === null) return FIRST;
  const k = kept as Record<string, unknown>;
  const size = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < SIZES ? (v as number) : undefined);
  const [narrow, wide] = [size(k["narrow"]), size(k["wide"])];
  return { names: k["names"] === true, newestLast: k["newestLast"] === true, ...(narrow === undefined ? {} : { narrow }), ...(wide === undefined ? {} : { wide }) };
}

let wall: Wall | null = null;
const listeners = new Set<() => void>();
const now = (): Wall => {
  if (wall) return wall;
  try {
    wall = readWall(localStorage.getItem(KEY));
  } catch {
    wall = FIRST;
  }
  return wall;
};
export function setWall(change: Partial<Wall>): void {
  wall = { ...now(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(wall));
  } catch {
    /* it is only remembered where it can be */
  }
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => {
  // Changed in another tab.
  const other = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    wall = null;
    fn();
  };
  listeners.add(fn);
  window.addEventListener("storage", other);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", other);
  };
};
export const useWall = (): Wall => React.useSyncExternalStore(subscribe, now, () => FIRST);

export const sizeOf = (w: Wall, narrow: boolean): number => (narrow ? w.narrow : w.wide) ?? firstSize(narrow ? 0 : Infinity);
export const setSize = (narrow: boolean, size: number): void => setWall(narrow ? { narrow: size } : { wide: size });

"use client";

import * as React from "react";
import type { PhotoMemory } from "@saas/contracts/photos";
import { useSession } from "@/lib/session";
import { PhotoImage, pictureOf } from "./photo-image";
import { plural } from "./storage";
import { usePhotosQuery } from "./storage-data";

/** The person's own day, wherever the server is. */
export const today = (now = new Date()): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
export const yearsAgo = (day: string, now = new Date()): string => {
  const n = now.getFullYear() - Number(day.slice(0, 4));
  return n === 1 ? "A year ago" : `${n} years ago`;
};

export function useMemories(orgId: string, on: boolean) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["library", "memories", today()], () => client.photoLibrary.memories(orgId, today()), { enabled: on, staleTime: 10 * 60_000 });
}

/** What was photographed on this day in years past. Nothing at all when there is none. */
export function MemoriesStrip({ orgId, memories, onOpen }: { orgId: string; memories: PhotoMemory[]; onOpen: (m: PhotoMemory) => void }) {
  if (memories.length === 0) return null;
  return (
    <section aria-label="On this day" className="space-y-2">
      <h2 className="text-sm font-semibold">On this day</h2>
      <ul className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0">
        {memories.map((m) => (
          <li key={m.day} className="shrink-0">
            <button type="button" onClick={() => onOpen(m)} className="relative block h-36 w-28 overflow-hidden rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:h-44 sm:w-36">
              <PhotoImage orgId={orgId} assetId={m.assets[0]!.id} version={pictureOf(m.assets[0]!)} alt="" className="h-full w-full" />
              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/60 to-transparent p-2.5 pt-8 text-white">
                <span className="block text-sm font-semibold">{yearsAgo(m.day)}</span>
                <span className="block text-xs">{plural(m.assets.length, "photo")}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

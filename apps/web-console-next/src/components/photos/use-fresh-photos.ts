"use client";

import * as React from "react";
import type { PhotoChange } from "@saas/contracts/photos";
import { useSession } from "@/lib/session";
import type { PhotoSource } from "./photo-source";

const SOON = 4000;
const LATER = 25_000;

/** What a list does about what changed: put it right where it is, or read the list again. */
export function applyChanges(source: PhotoSource, changes: PhotoChange[], belongs: (a: Extract<PhotoChange, { kind: "asset"; op: "upsert" }>["asset"]) => boolean): boolean {
  let again = false;
  const patch = [];
  const gone = [];
  for (const c of changes) {
    if (c.kind === "asset" && c.op === "delete") gone.push(c.id);
    else if (c.kind === "asset") {
      const place = source.find(c.id);
      const was = place && source.at(place);
      if (was && was.takenAt === c.asset.takenAt) patch.push(c.asset);
      else if (was || belongs(c.asset)) again = true;
    } else if (c.kind === "library" || c.kind === "partner" || c.kind === "stack") again = true;
  }
  const here = gone.filter((id) => source.find(id));
  if (here.length) source.remove(here);
  if (patch.length) source.patch(patch);
  // One that was deleted may be in a month that is not read yet.
  return again || here.length < gone.length;
}

/**
 * Follows what happens to the photos while a page is open, on other devices
 * too: asked every so often, and sooner while thumbnails are being made.
 */
export function useFreshPhotos(orgId: string, source: PhotoSource, belongs: (a: Extract<PhotoChange, { kind: "asset"; op: "upsert" }>["asset"]) => boolean, busy: boolean): void {
  const { client } = useSession();
  const is = React.useRef(belongs);
  is.current = belongs;
  const soon = React.useRef(busy);
  soon.current = busy;
  React.useEffect(() => {
    const abort = new AbortController();
    let cursor: string | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        if (document.visibilityState === "visible" && source.status() === "ready") {
          if (cursor === null) cursor = (await client.photoLibrary.changes(orgId, { since: "now" }, { signal: abort.signal })).cursor;
          let again = false;
          for (let more = true; more && !abort.signal.aborted; ) {
            const page = await client.photoLibrary.changes(orgId, { since: cursor, limit: 500 }, { signal: abort.signal });
            cursor = page.cursor;
            more = page.more;
            if (page.reset) [again, more] = [true, false];
            else if (applyChanges(source, page.changes, is.current)) again = true;
          }
          if (again && !abort.signal.aborted) await source.reload();
        }
      } catch {
        // Asked again later; what is on the page stays.
      }
      if (!abort.signal.aborted) timer = setTimeout(() => void ask(), soon.current ? SOON : LATER);
    };
    timer = setTimeout(() => void ask(), 500);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [client, orgId, source]);
}

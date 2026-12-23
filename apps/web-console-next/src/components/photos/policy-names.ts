"use client";

import * as React from "react";
import { useSession } from "@/lib/session";
import { usePeople } from "./people";
import type { Names } from "./policy";
import { usePhotosQuery, usePools } from "./storage-data";

/** Names for what rules know by its id. An album or a person this one may not see stays unnamed. */
export function usePolicyNames(orgId: string): Names {
  const { client } = useSession();
  const pools = usePools(orgId);
  const albums = usePhotosQuery(orgId, ["albums"], () => client.albums.list(orgId));
  const people = usePeople(orgId);
  return React.useMemo(
    () => ({
      pool: (id) => pools.data?.find((p) => p.id === id)?.name ?? (pools.data ? "a deleted pool" : "…"),
      album: (id) => (albums.data?.find((a) => a.id === id)?.name ? `“${albums.data.find((a) => a.id === id)!.name}”` : "an album you cannot see"),
      person: (id) => people.name(id).replace(/^You$/, "you"),
    }),
    [pools.data, albums.data, people],
  );
}

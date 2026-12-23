"use client";

import { useConnections, usePhotosQuery, usePolicies } from "./storage-data";
import { standOf, type Stand } from "./storage";
import { useSession } from "@/lib/session";

/** How the photos are kept, in a few words; null until it is known. Read seldom, since it is on every page. */
export function useStand(orgId: string): Stand | null {
  const { client } = useSession();
  const health = usePhotosQuery(orgId, ["storage", "health"], () => client.photos.storageHealth(orgId), { poll: () => 5 * 60_000 });
  const connections = useConnections(orgId);
  const policies = usePolicies(orgId);
  if ((!health.data && !health.error) || (!connections.data && !connections.error) || (!policies.data && !policies.error)) return null;
  return standOf(health.data, connections.data, policies.data);
}

"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { wrap, type ApiResult } from "@/lib/api";
import { useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { useToast } from "@/components/ui/toast";
import { photosErrorMessage } from "./photos";

// What the Photos and Storage pages read, each once for all of them.

export const photosKeys = {
  all: (orgId: string) => ["photos", orgId] as const,
  storage: (orgId: string) => ["photos", orgId, "storage"] as const,
  tenant: (orgId: string) => ["photos", orgId, "tenant"] as const,
};

/** Photos set up for the workspace, and this person's libraries. The first visit makes them. */
export function useTenant(orgId: string) {
  const { client } = useSession();
  return useApiQuery(photosKeys.tenant(orgId), () => wrap(() => client.photos.setup(orgId)), { staleTime: 5 * 60_000 });
}

/** Reads something once the workspace has photos set up; before that, there is nothing to ask. */
export function usePhotosQuery<T>(orgId: string, key: readonly unknown[], fn: () => Promise<T>, opts: Omit<NonNullable<Parameters<typeof useApiQuery<T>>[2]>, "enabled"> & { enabled?: boolean } = {}) {
  const tenant = useTenant(orgId);
  const q = useApiQuery<T>([...photosKeys.all(orgId), ...key], () => wrap(fn), { ...opts, enabled: tenant.data !== null && (opts.enabled ?? true) });
  return { ...q, loading: q.loading || tenant.loading, error: q.error ?? tenant.error, reload: tenant.error ? tenant.reload : q.reload };
}

export function useConnections(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["storage", "connections"], () => client.photos.connections(orgId));
}
/** The longest that any connection keeps the files of deleted photos; null while it is not known. */
export function useTrashDays(orgId: string, enabled: boolean): number | null {
  const { client } = useSession();
  const q = usePhotosQuery(
    orgId,
    ["storage", "trash-days"],
    async () => {
      const all = await client.photos.connections(orgId);
      const each = await Promise.all(all.map((c) => client.photos.connection(orgId, c.id)));
      return each.length ? Math.max(...each.map((c) => c.trash.days)) : null;
    },
    { enabled },
  );
  return q.error ? null : q.data;
}
export function useStorageHealth(orgId: string) {
  const { client } = useSession();
  // While copies are being made the numbers go down as one looks; and a page left open tells when that changes.
  return usePhotosQuery(orgId, ["storage", "health"], () => client.photos.storageHealth(orgId), { poll: (h) => ((h?.repairs?.waiting ?? 0) > 0 ? 5000 : 30_000) });
}
export function useProviders(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["storage", "providers"], () => client.photos.providers(orgId), { staleTime: 60 * 60_000 });
}
export function usePools(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["storage", "pools"], () => client.storagePlacement.pools(orgId));
}
export function usePolicies(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["storage", "policies"], () => client.storagePlacement.policies(orgId));
}
/** The computers at home. `every`: asked again after so many ms, for a page that shows whether they are there. */
export function useAgents(orgId: string, every?: number) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["storage", "agents"], () => client.photos.agents(orgId), every ? { poll: () => every } : {});
}
export function useScrubs(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["storage", "scrubs"], () => client.storagePlacement.scrubs(orgId), { poll: (all) => (all?.some((s) => !s.finishedAt) ? 4000 : false) });
}
export function useRebalances(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["storage", "rebalances"], () => client.storagePlacement.rebalances(orgId), { poll: (all) => (all?.some((r) => r.state === "running") ? 4000 : false) });
}

/**
 * Runs one change at a time. What was done is said in a toast; what went wrong
 * stays on the page as `problem` until the next try. Everything about storage
 * is then read again.
 */
export function useStorageAction(orgId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<{ code: string; text: string; details?: Record<string, unknown> | undefined } | null>(null);
  const run = React.useCallback(
    async <T,>(work: () => Promise<T>, done?: string | ((d: T) => string | null)): Promise<ApiResult<T>> => {
      setBusy(true);
      setProblem(null);
      const r = await wrap(work);
      setBusy(false);
      if (r.ok) {
        const said = typeof done === "function" ? done(r.data) : done;
        if (said) toast({ kind: "success", title: said });
      } else setProblem({ code: r.error.code, text: photosErrorMessage(r.error.code, r.error.message), details: r.error.details });
      await Promise.all([qc.invalidateQueries({ queryKey: photosKeys.storage(orgId) }), qc.invalidateQueries({ queryKey: photosKeys.tenant(orgId) })]);
      return r;
    },
    [orgId, qc, toast],
  );
  return { busy, problem, setProblem, run };
}

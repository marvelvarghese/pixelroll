"use client";

import * as React from "react";
import type { PublicMember } from "@saas/contracts/membership";
import { wrap } from "@/lib/api";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";

// Who is in the workspace, by name. Photos know people by their id only.

export interface Person {
  id: string;
  name: string;
}

/** The names of everyone in the workspace; the API may not say more than their ids. */
export function peopleOf(members: PublicMember[], me: Person | null): Person[] {
  return members.filter((m) => m.subjectType === "user" && m.status === "active").map((m) => (m.subjectId === me?.id ? me : { id: m.subjectId, name: (m as { displayName?: string | null }).displayName?.trim() || `Member ${m.subjectId.slice(-4)}` }));
}

export function usePeople(orgId: string) {
  const { client } = useSession();
  const profile = useApiQuery(qk.profile(), () => wrap(async () => (await client.auth.getProfile()).user));
  const members = useApiQuery(qk.members(orgId), () => wrap(async () => (await client.memberships.listMembers(orgId)).members), { staleTime: 5 * 60_000 });
  const me = profile.data;
  return React.useMemo(() => {
    const self: Person | null = me ? { id: me.id, name: me.displayName?.trim() || me.email.split("@")[0]! } : null;
    // Where people cannot be let into workspaces, there is no list of them: this person is alone.
    const alone = members.error?.code === "not_found";
    const everyone = members.data ? peopleOf(members.data, self) : alone && self ? [self] : null;
    const names = new Map(everyone?.map((p) => [p.id, p.name]));
    return {
      me: self,
      everyone,
      others: everyone?.filter((p) => p.id !== self?.id) ?? null,
      error: alone ? null : members.error,
      reload: members.reload,
      name: (id: string): string => (id === self?.id ? "You" : (names.get(id) ?? (everyone && self ? "Somebody who left" : "…"))),
    };
  }, [me, members.data, members.error, members.reload]);
}
export type People = ReturnType<typeof usePeople>;

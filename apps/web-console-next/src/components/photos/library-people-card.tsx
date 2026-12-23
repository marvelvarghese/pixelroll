"use client";

import * as React from "react";
import { useRouter, useParams } from "next/navigation";
import type { LibraryMember, PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/session";
import { LIBRARY_ROLE } from "./library";
import { LoadError, Notice } from "./page-parts";
import { PersonPicker } from "./person-picker";
import { usePeople } from "./people";
import { usePhotosQuery, useStorageAction } from "./storage-data";

type Role = "editor" | "viewer";

/** Everyone who sees all of a library, and letting people in or out. */
export function LibraryPeopleCard({ orgId, library }: { orgId: string; library: PhotosLibrary }) {
  const { client } = useSession();
  const router = useRouter();
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  const people = usePeople(orgId);
  const members = usePhotosQuery(orgId, ["storage", "library-members", library.id], () => client.photos.libraryMembers(orgId, library.id));
  const { busy, problem, run } = useStorageAction(orgId);
  const [asking, setAsking] = React.useState<LibraryMember | null>(null);
  const mine = library.role === "owner";
  const outside = people.others?.filter((p) => !members.data?.some((m) => m.userId === p.id)) ?? [];
  const set = (userId: string, role: Role, done: string) => run(() => client.photos.setLibraryMember(orgId, library.id, userId, role), done);
  const self = asking?.userId === people.me?.id;

  return (
    <Card>
      <CardHeader>
        <CardTitle>People</CardTitle>
        <CardDescription>They see every photo in it, also those added before they came. To show only some photos, share an album instead.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {problem && <Notice tone="error">{problem.text}</Notice>}
        {members.error && <LoadError what="who is in it" error={members.error} onRetry={members.reload} stale={members.data !== null} />}
        {members.data ? (
          <ul className="divide-y text-sm">
            {members.data.map((m) => (
              <li key={m.userId} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="min-w-0 break-words font-medium">{people.name(m.userId)}</span>
                <div className="flex items-center gap-2">
                  {mine && m.role !== "owner" ? (
                    <Select value={m.role} disabled={busy} onValueChange={(v) => void set(m.userId, v as Role, "Saved.")}>
                      <SelectTrigger className="w-48" aria-label={`What ${people.name(m.userId)} may do`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(["viewer", "editor"] as const).map((r) => (
                          <SelectItem key={r} value={r}>
                            {LIBRARY_ROLE[r].label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <span className="text-muted-foreground">{LIBRARY_ROLE[m.role].label}</span>
                  )}
                  {m.role !== "owner" && (mine || m.userId === people.me?.id) && (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(m)}>
                      {m.userId === people.me?.id ? "Leave" : "Remove"}
                      {m.userId !== people.me?.id && <span className="sr-only"> {people.name(m.userId)}</span>}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          members.loading && <Skeleton role="status" aria-label="Loading" className="h-12" />
        )}
        {mine && members.data && <PersonPicker people={people} choices={outside} busy={busy} label="Let somebody in" action="Let in" roles={(["viewer", "editor"] as const).map((r) => ({ value: r, label: LIBRARY_ROLE[r].label, help: LIBRARY_ROLE[r].help }))} onPick={(id, role) => set(id, role, `${people.name(id)} can see this library now.`).then((r) => r.ok)} />}
      </CardContent>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={self ? "Leave this library?" : `Remove ${asking ? people.name(asking.userId) : ""}?`}
        description={self ? "You no longer see its photos, except those shared with you in an album. Photos you added stay in it; you can still open them." : "They no longer see its photos, except those shared with them in an album. Photos they added stay in it."}
        confirmLabel={self ? "Leave" : "Remove"}
        onConfirm={async () => {
          const r = await run(() => client.photos.removeLibraryMember(orgId, library.id, asking!.userId), self ? "You left the library." : "Removed.");
          if (r.ok && self) router.push(`/orgs/${slug}/libraries`);
        }}
      />
    </Card>
  );
}

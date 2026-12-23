"use client";

import * as React from "react";
import type { PhotoAlbum } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { LinksList, NewLinkDialog, useLinks } from "./links-list";
import { LoadError } from "./page-parts";
import { usePeople } from "./people";
import { PersonPicker } from "./person-picker";
import { photosErrorMessage } from "./photos";
import { ALBUM_ROLE } from "./sharing";

/** Who sees an album: people of the workspace, and whoever has a link. */
export function AlbumShareDialog({ orgId, slug, album, onClose, onChange }: { orgId: string; slug: string; album: PhotoAlbum; onClose: () => void; onChange: () => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const people = usePeople(orgId);
  const links = useLinks(orgId, album.id);
  const [busy, setBusy] = React.useState(false);
  const [making, setMaking] = React.useState(false);
  const [removing, setRemoving] = React.useState<string | null>(null);
  const members = album.members ?? [];
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    const r = await wrap(work);
    setBusy(false);
    toast(r.ok ? { kind: "success", title: done } : { kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
    onChange();
    return r.ok;
  };
  if (making) {
    return (
      <NewLinkDialog
        orgId={orgId}
        to={{ albumId: album.id }}
        what="this album"
        onClose={() => {
          setMaking(false);
          links.reload();
          onChange();
        }}
      />
    );
  }
  return (
    <Dialog open onOpenChange={(on) => !on && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Share this album</DialogTitle>
          <DialogDescription>Only the photos in it are shown, also those you add later. The rest of your library stays yours.</DialogDescription>
        </DialogHeader>
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">People</h3>
          {members.length > 0 && (
            <ul className="divide-y text-sm">
              {members.map((m) => (
                <li key={m.userId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{people.name(m.userId)}</span>
                  <div className="flex items-center gap-2">
                    <Select value={m.role} disabled={busy} onValueChange={(v) => void run(() => client.albums.setMember(orgId, album.id, m.userId, v as "viewer" | "editor"), "Saved")}>
                      <SelectTrigger className="w-40" aria-label={`What ${people.name(m.userId)} may do`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.values(ALBUM_ROLE).map((r) => (
                          <SelectItem key={r.value} value={r.value}>
                            {r.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRemoving(m.userId)}>
                      Remove<span className="sr-only"> {people.name(m.userId)}</span>
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <PersonPicker people={people} choices={people.others?.filter((p) => !members.some((m) => m.userId === p.id)) ?? []} busy={busy} label="Share with" action="Share" alone="Make a link below to show it to somebody else." roles={Object.values(ALBUM_ROLE)} onPick={(id, role) => run(() => client.albums.setMember(orgId, album.id, id, role), `${people.name(id)} can see this album now`)} />
        </section>
        <section className="space-y-3 border-t pt-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold">Links</h3>
            <Button variant="outline" size="sm" onClick={() => setMaking(true)}>
              Make a link
            </Button>
          </div>
          {links.error && !links.data ? <LoadError what="its links" error={links.error} onRetry={links.reload} /> : links.data ? links.data.length > 0 ? <LinksList orgId={orgId} slug={slug} links={links.data} onChange={links.reload} /> : <p className="text-sm text-muted-foreground">No links. With one, anybody can open the album without an account.</p> : <Skeleton className="h-16" />}
        </section>
        <ConfirmDialog
          open={removing !== null}
          onOpenChange={(on) => !on && setRemoving(null)}
          title={`Stop sharing with ${removing ? people.name(removing) : ""}?`}
          description="They no longer see this album. Photos they added to it stay in it."
          confirmLabel="Stop sharing"
          onConfirm={async () => {
            await run(() => client.albums.removeMember(orgId, album.id, removing!), "Removed");
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

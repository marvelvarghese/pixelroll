"use client";

import * as React from "react";
import type { LockedFiles } from "@saas/contracts/photos";
import { Trash2 } from "lucide-react";
import { ListSource } from "@/components/photos/photo-source";
import { useSource } from "@/components/photos/photo-grid";
import { PhotosHead, PhotosPage } from "@/components/photos/photos-page";
import { PhotosView, useWho } from "@/components/photos/photos-view";
import { photosErrorMessage } from "@/components/photos/photos";
import { mayErase } from "@/components/photos/photo-rules";
import { plural } from "@/components/photos/storage";
import { EraseDialog, lockedIn, lockedText } from "@/components/photos/erase-dialog";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function Page() {
  return <PhotosPage>{(org, slug) => <Trash orgId={org.id} slug={slug} />}</PhotosPage>;
}

function Trash({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const who = useWho(orgId);
  const source = React.useMemo(() => new ListSource({ page: (cursor) => client.photoLibrary.trashed(orgId, cursor), keep: (a) => a.trashedAt !== null }), [client, orgId]);
  useSource(source);
  const [asking, setAsking] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const count = source.sections()[0]?.count ?? 0;
  const erasable = Array.from({ length: Math.min(count, 200) }, (_, index) => source.at({ section: 0, index })).some((a) => a && mayErase(a, who));

  // The API does so many in one call, and says when there are more.
  const all = async (how: "emptyTrash" | "restoreTrash", deleteFilesNow = false) => {
    setBusy(true);
    let n = 0;
    const locked: (LockedFiles | undefined)[] = [];
    const r = await wrap(async () => {
      for (let more = true; more; ) {
        const did: Awaited<ReturnType<typeof client.photoLibrary.emptyTrash>> = how === "emptyTrash" ? await client.photoLibrary.emptyTrash(orgId, { deleteFilesNow }) : await client.photoLibrary.restoreTrash(orgId);
        locked.push(did.filesLocked);
        n += did.changed;
        more = did.more && did.changed > 0;
      }
    });
    setBusy(false);
    if (r.ok) toast({ kind: "success", title: how === "emptyTrash" ? `${plural(n, "photo")} deleted` : `${plural(n, "photo")} restored`, ...(lockedIn(locked) ? { description: lockedText(lockedIn(locked)) } : {}) });
    else toast({ kind: "error", title: n ? `Stopped after ${plural(n, "photo")}` : "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
    await source.reload();
  };

  return (
    <div className="space-y-4">
      <PhotosHead slug={slug} title="Trash" description="Photos stay here for 30 days and are then deleted for good. Until then you can restore them.">
        {count > 0 && (
          <>
            <Button variant="outline" disabled={busy} onClick={() => void all("restoreTrash")}>
              Restore all
            </Button>
            {erasable && (
              <Button variant="destructive" disabled={busy} onClick={() => setAsking(true)}>
                Empty trash
              </Button>
            )}
          </>
        )}
      </PhotosHead>
      <PhotosView orgId={orgId} slug={slug} source={source} view="trash" label="Trash" empty={<EmptyState icon={Trash2} title="The trash is empty" description="Photos you delete come here first." />} />
      <EraseDialog orgId={orgId} open={asking} onOpenChange={setAsking} title="Empty the trash?" what="PixelRoll forgets every photo in it that is yours to delete, at once." confirmLabel="Empty trash" onErase={(now) => all("emptyTrash", now)} />
    </div>
  );
}

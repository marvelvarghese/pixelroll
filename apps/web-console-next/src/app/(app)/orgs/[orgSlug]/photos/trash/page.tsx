"use client";

import * as React from "react";
import { Trash2 } from "lucide-react";
import { ListSource } from "@/components/photos/photo-source";
import { useSource } from "@/components/photos/photo-grid";
import { PhotosHead, PhotosPage } from "@/components/photos/photos-page";
import { PhotosView, useWho } from "@/components/photos/photos-view";
import { photosErrorMessage } from "@/components/photos/photos";
import { mayErase } from "@/components/photos/photo-rules";
import { erasedText, plural } from "@/components/photos/storage";
import { useTrashDays } from "@/components/photos/storage-data";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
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
  const trashDays = useTrashDays(orgId, asking);
  const [busy, setBusy] = React.useState(false);
  const count = source.sections()[0]?.count ?? 0;
  const erasable = Array.from({ length: Math.min(count, 200) }, (_, index) => source.at({ section: 0, index })).some((a) => a && mayErase(a, who));

  // The API does so many in one call, and says when there are more.
  const all = async (how: "emptyTrash" | "restoreTrash") => {
    setBusy(true);
    let n = 0;
    const r = await wrap(async () => {
      for (let more = true; more; ) {
        const did = await client.photoLibrary[how](orgId);
        n += did.changed;
        more = did.more && did.changed > 0;
      }
    });
    setBusy(false);
    if (r.ok) toast({ kind: "success", title: how === "emptyTrash" ? `${plural(n, "photo")} deleted` : `${plural(n, "photo")} restored` });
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
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Empty the trash?"
        description={`Every photo in it that is yours to delete is forgotten by PixelRoll at once, and this cannot be undone here. ${erasedText(trashDays)}`}
        confirmLabel="Empty trash"
        onConfirm={() => all("emptyTrash")}
      />
    </div>
  );
}

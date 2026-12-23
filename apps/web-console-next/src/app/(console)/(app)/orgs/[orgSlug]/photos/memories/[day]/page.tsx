"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays } from "lucide-react";
import { useAlbumActs } from "@/components/photos/album-acts";
import { dayOf } from "@/components/photos/describe";
import { yearsAgo } from "@/components/photos/memories-strip";
import { PageHeader } from "@/components/photos/page-parts";
import { ListSource } from "@/components/photos/photo-source";
import { PhotosPage } from "@/components/photos/photos-page";
import { PhotosView } from "@/components/photos/photos-view";
import { photosErrorMessage } from "@/components/photos/photos";
import { photosKeys } from "@/components/photos/storage-data";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function Page() {
  return <PhotosPage>{(org, slug) => <Memory orgId={org.id} slug={slug} />}</PhotosPage>;
}

function Memory({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const router = useRouter();
  const given = useParams<{ day: string }>()?.day ?? "";
  const day = /^\d{4}-\d\d-\d\d$/.test(given) ? given : null;
  const [saved, setSaved] = React.useState(false);
  const source = React.useMemo(
    () =>
      new ListSource({
        page: async () => {
          const m = day ? (await client.photoLibrary.memories(orgId, `${new Date().getFullYear()}${day.slice(4)}`)).find((x) => x.day === day) : undefined;
          setSaved(m?.saved ?? false);
          return { data: m?.assets ?? [], meta: { cursor: null } };
        },
        keep: (a) => !a.trashedAt && a.visibility === "timeline",
      }),
    [client, orgId, day],
  );
  const albums = useAlbumActs(orgId, slug);
  React.useEffect(() => {
    if (day) void wrap(() => client.photoLibrary.updateMemory(orgId, day, { seen: true }));
  }, [client, orgId, day]);

  const change = async (patch: { saved?: boolean; hidden?: boolean }) => {
    const r = await wrap(() => client.photoLibrary.updateMemory(orgId, day!, patch));
    if (!r.ok) return toast({ kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
    setSaved(r.data.saved);
    void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library", "memories"] });
    if (patch.hidden) {
      toast({ kind: "success", title: "This day will not be shown again" });
      router.push(`/orgs/${slug}/photos`);
    }
  };
  return (
    <div className="space-y-4">
      <PageHeader title={day ? yearsAgo(day) : "On this day"} description={day ? dayOf(day) : undefined}>
        {day && (
          <>
            <Button variant="outline" aria-pressed={saved} onClick={() => void change({ saved: !saved })}>
              {saved ? "Kept" : "Keep this memory"}
            </Button>
            <Button variant="ghost" onClick={() => void change({ hidden: true })}>
              Do not show again
            </Button>
          </>
        )}
      </PageHeader>
      <PhotosView orgId={orgId} slug={slug} source={source} view="search" label="Photos of that day" act={albums.act} empty={<EmptyState icon={CalendarDays} title="Nothing from that day" description="There are no photos of it in your timeline." primaryAction={{ label: "All photos", href: `/orgs/${slug}/photos` }} />} />
      {albums.dialogs}
    </div>
  );
}

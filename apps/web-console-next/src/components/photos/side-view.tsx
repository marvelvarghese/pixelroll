"use client";

import * as React from "react";
import { Archive, Heart, Lock, type LucideIcon } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { EmptyState } from "@/components/ui/empty-state";
import { useSession } from "@/lib/session";
import { useAlbumActs } from "./album-acts";
import { MonthSource } from "./photo-source";
import type { PhotoView } from "./photo-rules";
import { PhotosHead } from "./photos-page";
import { PhotosView } from "./photos-view";
import { useFreshPhotos } from "./use-fresh-photos";
import { MonthPicker, useMonths } from "./month-picker";

const VIEWS: Record<"favourites" | "archive" | "locked", { title: string; description: string; icon: LucideIcon; empty: string; help: string; filter: { favourite?: boolean; visibility?: "archive" | "locked" }; belongs: (a: PhotoAsset) => boolean }> = {
  favourites: {
    title: "Favourites", description: "Photos you marked with a heart.", icon: Heart, empty: "No favourites yet", help: "Open a photo and choose the heart to keep it here.",
    filter: { favourite: true }, belongs: (a) => a.favourite && a.visibility === "timeline" && !a.trashedAt,
  },
  archive: {
    title: "Archive", description: "Out of your timeline, but still in albums and in search. Their copies are kept as before.", icon: Archive, empty: "The archive is empty", help: "Move receipts, screenshots and the like here to keep them out of your timeline.",
    filter: { visibility: "archive" }, belongs: (a) => a.visibility === "archive" && !a.trashedAt,
  },
  locked: {
    title: "Locked", description: "Only you see these, even in a library you share. They are in no album or link, and never sent to an AI service.", icon: Lock, empty: "No locked photos", help: "Lock a photo from the menu when it is open. Only you will see it.",
    filter: { visibility: "locked" }, belongs: (a) => a.visibility === "locked" && !a.trashedAt,
  },
};

/** Favourites, the archive, and locked photos: a timeline each. */
export function SideView({ orgId, slug, which }: { orgId: string; slug: string; which: keyof typeof VIEWS }) {
  const { client } = useSession();
  const v = VIEWS[which];
  const source = React.useMemo(
    () => new MonthSource({ buckets: () => client.photos.timeline(orgId, v.filter), page: (bucket, cursor) => client.photos.timelineBucket(orgId, bucket, v.filter, cursor), keep: v.belongs }),
    [client, orgId, v],
  );
  useFreshPhotos(orgId, source, v.belongs, false);
  const months = useMonths(source);
  const albums = useAlbumActs(orgId, slug);
  return (
    <div className="space-y-4">
      <PhotosHead slug={slug} title={v.title} description={v.description} />
      <PhotosView orgId={orgId} slug={slug} source={source} view={which as PhotoView} label={v.title} gridRef={months.grid} onSection={months.setAt} toolbar={<MonthPicker source={source} months={months} />} act={albums.act} empty={<EmptyState icon={v.icon} title={v.empty} description={v.help} />} />
      {albums.dialogs}
    </div>
  );
}

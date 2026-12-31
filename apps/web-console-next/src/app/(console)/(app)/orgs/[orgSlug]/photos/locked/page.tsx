"use client";

import { OutOfSight } from "@/components/photos/out-of-sight";
import { PhotosHead, PhotosPage } from "@/components/photos/photos-page";
import { SideView } from "@/components/photos/side-view";

export default function Page() {
  return <PhotosPage>{(org, slug) => <Locked orgId={org.id} slug={slug} />}</PhotosPage>;
}

function Locked({ orgId, slug }: { orgId: string; slug: string }) {
  return (
    <OutOfSight head={<PhotosHead slug={slug} title="Locked" />}>
      <SideView orgId={orgId} slug={slug} which="locked" />
    </OutOfSight>
  );
}

"use client";

import { PhotosPage } from "@/components/photos/photos-page";
import { SideView } from "@/components/photos/side-view";

export default function Page() {
  return <PhotosPage>{(org, slug) => <SideView orgId={org.id} slug={slug} which="favourites" />}</PhotosPage>;
}

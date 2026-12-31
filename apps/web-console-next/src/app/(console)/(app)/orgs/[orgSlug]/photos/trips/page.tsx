"use client";

import { PhotosPage } from "@/components/photos/photos-page";
import { Trips } from "@/components/photos/trips";

export default function Page() {
  return <PhotosPage>{(org, slug) => <Trips orgId={org.id} slug={slug} />}</PhotosPage>;
}

"use client";

import { Cleanup } from "@/components/photos/cleanup-page";
import { PhotosPage } from "@/components/photos/photos-page";

export default function Page() {
  return <PhotosPage>{(org, slug) => <Cleanup orgId={org.id} slug={slug} />}</PhotosPage>;
}

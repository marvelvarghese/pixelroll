"use client";

import { HomePage } from "@/components/photos/home-page";
import { PhotosPage } from "@/components/photos/photos-page";

export default function Page() {
  return <PhotosPage>{(org, slug) => <HomePage org={org} slug={slug} />}</PhotosPage>;
}

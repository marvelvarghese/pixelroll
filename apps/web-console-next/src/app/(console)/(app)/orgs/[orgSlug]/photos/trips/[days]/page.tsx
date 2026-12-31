"use client";

import { useParams } from "next/navigation";
import { PhotosPage } from "@/components/photos/photos-page";
import { TripPage } from "@/components/photos/trips";

export default function Page() {
  const days = useParams<{ days: string }>()?.days ?? "";
  return <PhotosPage>{(org, slug) => <TripPage key={days} orgId={org.id} slug={slug} days={days} />}</PhotosPage>;
}

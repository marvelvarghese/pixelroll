"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FolderHeart, Plus } from "lucide-react";
import type { PhotoAlbum } from "@saas/contracts/photos";
import { AlbumCover, useAlbums } from "@/components/photos/album-acts";
import { AlbumForm } from "@/components/photos/album-form";
import { LoadError, PageHeader } from "@/components/photos/page-parts";
import { usePeople } from "@/components/photos/people";
import { PhotosPage } from "@/components/photos/photos-page";
import { spanOf } from "@/components/photos/sharing";
import { plural } from "@/components/photos/storage";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";

export default function Page() {
  return <PhotosPage>{(org, slug) => <Albums orgId={org.id} slug={slug} />}</PhotosPage>;
}

function Albums({ orgId, slug }: { orgId: string; slug: string }) {
  const router = useRouter();
  const albums = useAlbums(orgId);
  const people = usePeople(orgId);
  const [making, setMaking] = React.useState(false);
  const mine = albums.data?.filter((a) => a.role === "owner") ?? [];
  const others = albums.data?.filter((a) => a.role !== "owner") ?? [];
  return (
    <div className="space-y-6">
      <PageHeader title="Albums" description="Photos you gather, and the only ones people see when you share an album.">
        <Button onClick={() => setMaking(true)}>
          <Plus aria-hidden /> New album
        </Button>
      </PageHeader>
      {albums.error && <LoadError what="your albums" error={albums.error} onRetry={albums.reload} stale={albums.data !== null} />}
      {albums.loading && (
        <div role="status" aria-label="Loading albums" className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="aspect-square rounded-lg" />
          ))}
        </div>
      )}
      {albums.data?.length === 0 && <EmptyState icon={FolderHeart} title="No albums yet" description="Make one for a trip or a person, and share it with family or friends." primaryAction={{ label: "New album", onClick: () => setMaking(true) }} />}
      {mine.length > 0 && <Shelf orgId={orgId} slug={slug} title={others.length > 0 ? "Your albums" : null} albums={mine} of={() => null} />}
      {others.length > 0 && <Shelf orgId={orgId} slug={slug} title="Shared with you" albums={others} of={(a) => `From ${people.name(a.ownerId)}`} />}
      {making && <AlbumForm orgId={orgId} onClose={() => setMaking(false)} onSaved={(a) => router.push(`/orgs/${slug}/albums/${a.id}`)} />}
    </div>
  );
}

function Shelf({ orgId, slug, title, albums, of }: { orgId: string; slug: string; title: string | null; albums: PhotoAlbum[]; of: (a: PhotoAlbum) => string | null }) {
  return (
    <section className="space-y-3" aria-label={title ?? "Your albums"}>
      {title && <h2 className="text-sm font-semibold">{title}</h2>}
      <ul className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
        {albums.map((a) => (
          <li key={a.id} className="min-w-0">
            <Link href={`/orgs/${slug}/albums/${a.id}`} className="group block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              <AlbumCover orgId={orgId} assetId={a.coverAssetId} className="aspect-square w-full rounded-lg" />
              <span className="mt-2 block truncate text-sm font-medium group-hover:underline">{a.name}</span>
              <span className="block text-xs text-muted-foreground">{[of(a), plural(a.assetCount, "photo"), a.role === "owner" && a.shared ? "shared" : null].filter(Boolean).join(" · ")}</span>
              {spanOf(a) && <span className="block text-xs text-muted-foreground">{spanOf(a)}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

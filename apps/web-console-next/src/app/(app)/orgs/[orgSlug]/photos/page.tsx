"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Images } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { useAlbumActs } from "@/components/photos/album-acts";
import { MemoriesStrip, useMemories } from "@/components/photos/memories-strip";
import { MonthPicker, useMonths } from "@/components/photos/month-picker";
import { usePeople } from "@/components/photos/people";
import { useSource } from "@/components/photos/photo-grid";
import { MonthSource } from "@/components/photos/photo-source";
import { PhotosHead, PhotosPage } from "@/components/photos/photos-page";
import { PhotosView } from "@/components/photos/photos-view";
import { canManage } from "@/components/photos/problems";
import { useConnections, usePhotosQuery, useTenant } from "@/components/photos/storage-data";
import { UnfinishedUploads } from "@/components/photos/unfinished-uploads";
import { LookingAt } from "@/components/photos/vault";
import { UnlockNotice } from "@/components/photos/unlock";
import { useUpload } from "@/components/photos/uploads";
import { useFreshPhotos } from "@/components/photos/use-fresh-photos";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSession } from "@/lib/session";

export default function Page() {
  return <PhotosPage>{(org, slug) => <Timeline orgId={org.id} slug={slug} manage={canManage(org.role)} />}</PhotosPage>;
}

function Timeline({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const { client } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const tenant = useTenant(orgId);
  const people = usePeople(orgId);
  const connections = useConnections(orgId);
  const partners = usePhotosQuery(orgId, ["library", "partners"], () => client.partners.list(orgId));
  const libraryId = params.get("library");
  const partnerId = params.get("partner");
  const everything = !libraryId && !partnerId;

  const source = React.useMemo(() => {
    const filter = { collapseStacks: true, ...(libraryId ? { libraryId } : partnerId ? { ownerId: partnerId } : { partners: true }) };
    return new MonthSource({ buckets: () => client.photos.timeline(orgId, filter), page: (bucket, cursor) => client.photos.timelineBucket(orgId, bucket, filter, cursor), keep: (a) => a.visibility === "timeline" && !a.trashedAt });
  }, [client, orgId, libraryId, partnerId]);
  useSource(source);
  const waiting = source.sections().slice(0, 2).some((s, section) => Array.from({ length: Math.min(s.count, 60) }, (_, index) => source.at({ section, index })).some((a) => a?.thumbnail === "pending"));
  useFreshPhotos(orgId, source, (a: PhotoAsset) => a.visibility === "timeline" && !a.trashedAt && (!libraryId || a.libraryId === libraryId) && (!partnerId || a.ownerId === partnerId), waiting);

  const memories = useMemories(orgId, everything);
  const months = useMonths(source);
  const albums = useAlbumActs(orgId, slug);
  const libraries = tenant.data?.libraries ?? [];
  // To the library that is looked at, and to no other in its place; otherwise to one's own.
  const into = libraries.filter((l) => (libraryId ? l.id === libraryId && l.role !== "viewer" : l.role === "owner"));
  const upload = useUpload({ orgId, to: into, onArrive: () => void source.reload() });
  const onlySee = libraryId !== null && tenant.data !== null && into.length === 0;
  const sharing = partners.data?.sharedBy ?? [];
  const noStorage = connections.data !== null && connections.data.length === 0;

  const whose = libraryId ? `library:${libraryId}` : partnerId ? `partner:${partnerId}` : "all";
  const choose = (v: string) => {
    const [kind, id] = v.split(":");
    router.replace(kind === "all" ? `/orgs/${slug}/photos` : `/orgs/${slug}/photos?${kind}=${encodeURIComponent(id!)}`);
  };
  const filter = (libraries.length > 1 || sharing.length > 0 || !everything) && (
    <Select value={whose} onValueChange={choose}>
      <SelectTrigger aria-label="Whose photos" className="w-auto min-w-40 max-w-64">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">Everyone&apos;s photos</SelectItem>
        {libraries.map((l) => (
          <SelectItem key={l.id} value={`library:${l.id}`}>
            {l.name}
          </SelectItem>
        ))}
        {sharing.map((p) => (
          <SelectItem key={p.userId} value={`partner:${p.userId}`}>
            {people.name(p.userId)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <div className="space-y-4">
      <PhotosHead
        slug={slug}
        title="Photos"
      >
        {filter}
        {!noStorage && !onlySee && upload.button}
      </PhotosHead>
      {!partnerId && <UnfinishedUploads orgId={orgId} />}
      {!partnerId && libraries.filter((l) => !libraryId || l.id === libraryId).map((l) => <UnlockNotice key={l.id} orgId={orgId} libraryId={l.id} />)}
      {everything && memories.data && source.status() === "ready" && source.sections().length > 0 && <MemoriesStrip orgId={orgId} memories={memories.data} onOpen={(m) => router.push(`/orgs/${slug}/photos/memories/${m.day}`)} />}
      <LookingAt.Provider value={libraryId}>
      <PhotosView
        orgId={orgId}
        slug={slug}
        source={source}
        view={partnerId ? "partner" : "all"}
        label="Photos"
        ready={!everything || !memories.loading}
        toolbar={<MonthPicker source={source} months={months} />}
        gridRef={months.grid}
        onSection={months.setAt}
        act={albums.act}
        empty={
          partnerId || onlySee ? (
            <EmptyState icon={Images} title="No photos here yet" description="They show up here when they are added." />
          ) : noStorage ? (
            manage ? (
              <EmptyState icon={Images} title="First, connect your storage" description="PixelRoll keeps your photos on storage that is yours: a bucket, Google Drive, Dropbox and others. Then you can upload." primaryAction={{ label: "Add storage", href: `/orgs/${slug}/storage/new` }} />
            ) : (
              <EmptyState icon={Images} title="No storage yet" description="Ask an owner or admin of this workspace to connect storage. Then you can upload." />
            )
          ) : (
            <EmptyState icon={Images} title="No photos yet" description="Upload your first ones. Each is copied to the storage you chose." primaryAction={{ label: "Upload photos", onClick: upload.open }} />
          )
        }
      />
      </LookingAt.Provider>
      {albums.dialogs}
    </div>
  );
}

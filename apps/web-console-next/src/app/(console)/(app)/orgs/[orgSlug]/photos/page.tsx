"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Heart, Images, Video } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { useAlbumActs } from "@/components/photos/album-acts";
import { MemoriesStrip, useMemories } from "@/components/photos/memories-strip";
import { LookButton, useLookCard } from "@/components/photos/look-card";
import { lookAddress, lookOf, noneWords, ONLY, onlyWords, type Look } from "@/components/photos/looks";
import { useMonths } from "@/components/photos/month-picker";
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
import { TimesView } from "@/components/photos/times-view";
import { useBegin } from "@/components/photos/use-begin";
import { useFreshPhotos } from "@/components/photos/use-fresh-photos";
import { useWall } from "@/components/photos/wall";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSession } from "@/lib/session";

export default function Page() {
  return <PhotosPage>{(org, slug) => <Timeline orgId={org.id} slug={slug} manage={canManage(org.role)} />}</PhotosPage>;
}

/** A year leads to its months, and a month to its photos. */
const closer = (id: string): Partial<Look> => (id.length === 4 ? { reach: "months", at: id } : { reach: "all", at: id });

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

  const look = lookOf(params);
  const { reach, at } = look;
  // Which are a partner's favourites is their own business.
  const offered = ONLY.map((o) => o.id).filter((o) => o !== "favourites" || !partnerId);
  const favourites = look.only.includes("favourites") && !partnerId;
  const videos = look.only.includes("videos");
  const only = look.only.filter((o) => offered.includes(o));
  const filtered = only.length > 0;
  const { newestLast } = useWall();

  const filter = React.useMemo(
    () => ({ collapseStacks: true, ...(favourites ? { favourite: true } : {}), ...(videos ? { kind: "video" as const } : {}), ...(libraryId ? { libraryId } : partnerId ? { ownerId: partnerId } : { partners: true }) }),
    [libraryId, partnerId, favourites, videos],
  );
  const belongs = React.useCallback((a: PhotoAsset) => a.visibility === "timeline" && !a.trashedAt && (!favourites || a.favourite) && (!videos || a.kind === "video"), [favourites, videos]);
  const source = React.useMemo(
    () =>
      new MonthSource({
        buckets: () => client.photos.timeline(orgId, filter),
        page: (bucket, cursor) => client.photos.timelineBucket(orgId, bucket, { ...filter, ...(newestLast ? { order: "asc" as const } : {}) }, cursor),
        keep: belongs,
        oldestFirst: newestLast,
      }),
    [client, orgId, filter, newestLast, belongs],
  );
  useSource(source);
  const covers = usePhotosQuery(orgId, ["library", "months", filter], () => client.photos.timeline(orgId, { ...filter, covers: true }), { enabled: reach !== "all" });
  const newest = newestLast ? source.sections().length - 2 : 0;
  const waiting = source.sections().some((s, section) => section >= newest && section < newest + 2 && Array.from({ length: Math.min(s.count, 60) }, (_, i) => source.at({ section, index: newestLast ? s.count - 1 - i : i })).some((a) => a?.thumbnail === "pending"));
  useFreshPhotos(orgId, source, (a: PhotoAsset) => belongs(a) && (!libraryId || a.libraryId === libraryId) && (!partnerId || a.ownerId === partnerId), waiting);

  // What was taken on this day is for the whole of one's photos, and stands above them.
  const above = everything && !filtered && reach === "all";
  const memories = useMemories(orgId, above);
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
  const go = (change: Partial<Look>, how: "push" | "replace" = "push") => {
    const to = lookAddress(window.location.href, change);
    if (how === "push") window.history.pushState(null, "", to);
    else window.history.replaceState(null, "", to);
  };
  const card = useLookCard({ reach, only, offered, onReach: (r) => go({ reach: r, at: r === "all" ? null : (here?.id.slice(0, r === "years" ? 4 : 7) ?? at) }, "replace"), onOnly: (o) => go({ only: o, at }, "replace") });
  const here = reach === "all" ? source.sections()[months.at] : undefined;
  const words = onlyWords(only);
  const toolbar = <LookButton title={reach === "years" ? "Years" : reach === "months" ? "Months" : (here?.label ?? "Photos")} only={words} onOpen={card.open} />;
  const photoOpen = params.get("photo") !== null;
  useBegin({ source, grid: months.grid, shown: reach === "all" && (!above || !memories.loading), over: photoOpen, at, newestLast });
  const none = <EmptyState icon={videos && !favourites ? Video : Heart} title={noneWords(only)} primaryAction={{ label: "Show all photos", onClick: () => go({ only: [] }, "replace") }} />;

  const whoseSelect = (libraries.length > 1 || sharing.length > 0 || !everything) && (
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
        {whoseSelect}
        {!noStorage && !onlySee && (
          <Button asChild variant="outline">
            <Link href={`/orgs/${slug}/import`}>Import</Link>
          </Button>
        )}
        {!noStorage && !onlySee && upload.button}
      </PhotosHead>
      {!partnerId && <UnfinishedUploads orgId={orgId} />}
      {!partnerId && libraries.filter((l) => !libraryId || l.id === libraryId).map((l) => <UnlockNotice key={l.id} orgId={orgId} libraryId={l.id} />)}
      {above && memories.data && source.status() === "ready" && source.sections().length > 0 && <MemoriesStrip orgId={orgId} memories={memories.data} onOpen={(m) => router.push(`/orgs/${slug}/photos/memories/${m.day}`)} />}
      <LookingAt.Provider value={libraryId}>
      <div ref={card.behind}>
      {reach !== "all" ? (
        <TimesView
          orgId={orgId}
          reach={reach}
          at={at}
          months={covers.data}
          loading={covers.loading}
          error={covers.error}
          onRetry={covers.reload}
          newestLast={newestLast}
          hrefOf={(id) => lookAddress(typeof window === "undefined" ? "https://pixelroll.app" : window.location.href, closer(id))}
          onCloser={(id) => go(closer(id))}
          toolbar={toolbar}
          empty={
            <div className="space-y-2">
              {toolbar}
              {filtered ? none : <EmptyState icon={Images} title="No photos yet" />}
            </div>
          }
        />
      ) : (
      <PhotosView
        orgId={orgId}
        slug={slug}
        source={source}
        view={partnerId ? "partner" : "all"}
        label="Photos"
        ready={!above || !memories.loading}
        toolbar={toolbar}
        gridRef={months.grid}
        onSection={months.setAt}
        act={albums.act}
        empty={
          filtered ? (
            <div className="space-y-2">
              {toolbar}
              {none}
            </div>
          ) : partnerId || onlySee ? (
            <EmptyState icon={Images} title="No photos here yet" />
          ) : noStorage ? (
            manage ? (
              <EmptyState icon={Images} title="First, connect your storage" primaryAction={{ label: "Connect storage", href: `/orgs/${slug}/storage/new` }} />
            ) : (
              <EmptyState icon={Images} title="No storage yet" description="Ask an owner or admin." />
            )
          ) : (
            <EmptyState icon={Images} title="No photos yet" primaryAction={{ label: "Upload photos", onClick: upload.open }} />
          )
        }
      />
      )}
      </div>
      </LookingAt.Provider>
      {card.element}
      {albums.dialogs}
    </div>
  );
}

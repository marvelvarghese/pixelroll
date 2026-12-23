"use client";

import * as React from "react";
import Link from "next/link";
import { Link2, Share2, UserPlus } from "lucide-react";
import { AlbumCover, useAlbums } from "@/components/photos/album-acts";
import { dayOf } from "@/components/photos/describe";
import { LinksList, useLinks } from "@/components/photos/links-list";
import { LoadError, PageHeader } from "@/components/photos/page-parts";
import { usePeople } from "@/components/photos/people";
import { PersonPicker } from "@/components/photos/person-picker";
import { photosErrorMessage } from "@/components/photos/photos";
import { PhotosPage } from "@/components/photos/photos-page";
import { canManage } from "@/components/photos/problems";
import { usePhotosQuery } from "@/components/photos/storage-data";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function Page() {
  return (
    <PhotosPage>
      {(org, slug) => (
        <div className="space-y-6">
          <PageHeader title="Sharing">
            {canManage(org.role) && (
              <Button asChild variant="outline">
                <Link href={`/orgs/${slug}/people?invite`}>
                  <UserPlus aria-hidden /> Invite
                </Link>
              </Button>
            )}
            <ShareAlbum orgId={org.id} slug={slug} />
          </PageHeader>
          <Links orgId={org.id} slug={slug} />
          <Partners orgId={org.id} slug={slug} />
        </div>
      )}
    </PhotosPage>
  );
}

/** Which album, and then its own page asks with whom. */
function ShareAlbum({ orgId, slug }: { orgId: string; slug: string }) {
  const albums = useAlbums(orgId);
  const [open, setOpen] = React.useState(false);
  const mine = albums.data?.filter((a) => a.role === "owner") ?? [];
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Share2 aria-hidden /> Share an album
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Which album?</DialogTitle>
            <DialogDescription className="sr-only">Then you choose who sees it.</DialogDescription>
          </DialogHeader>
          {albums.error && <LoadError what="your albums" error={albums.error} onRetry={albums.reload} stale={albums.data !== null} />}
          {albums.loading && <Skeleton role="status" aria-label="Loading" className="h-28 w-full" />}
          {albums.data && mine.length === 0 && (
            <div className="space-y-4">
              <p className="text-sm">You have no album yet.</p>
              <Button asChild>
                <Link href={`/orgs/${slug}/albums`}>Go to albums</Link>
              </Button>
            </div>
          )}
          {mine.length > 0 && (
            <ul className="divide-y">
              {mine.map((a) => (
                <li key={a.id}>
                  <Link href={`/orgs/${slug}/albums/${a.id}?share`} className="flex items-center gap-3 rounded py-2 font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <AlbumCover orgId={orgId} assetId={a.coverAssetId} className="h-12 w-12 shrink-0" />
                    <span className="min-w-0 truncate">{a.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Links({ orgId, slug }: { orgId: string; slug: string }) {
  const links = useLinks(orgId);
  const albums = useAlbums(orgId);
  return (
    <section className="space-y-3">
      <h2 className="text-base font-semibold">Links</h2>
      {links.error && <LoadError what="your links" error={links.error} onRetry={links.reload} stale={links.data !== null} />}
      {links.loading && <Skeleton role="status" aria-label="Loading" className="h-28 w-full" />}
      {links.data?.length === 0 && <EmptyState icon={Link2} title="No links" primaryAction={{ label: "Go to albums", href: `/orgs/${slug}/albums` }} className="py-10" />}
      {links.data && links.data.length > 0 && <LinksList orgId={orgId} slug={slug} links={links.data} albumNames={new Map(albums.data?.map((a) => [a.id, a.name]))} onChange={links.reload} />}
    </section>
  );
}

function Partners({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const people = usePeople(orgId);
  const partners = usePhotosQuery(orgId, ["library", "partners"], () => client.partners.list(orgId));
  const [busy, setBusy] = React.useState(false);
  const [asking, setAsking] = React.useState<string | null>(null);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    const r = await wrap(work);
    setBusy(false);
    toast(r.ok ? { kind: "success", title: done } : { kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
    partners.reload();
    return r.ok;
  };
  const p = partners.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Partners</CardTitle>
        <CardDescription>They see all your photos, also new ones. Not archived, locked or deleted ones.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 text-sm">
        {partners.error && <LoadError what="your partners" error={partners.error} onRetry={partners.reload} stale={p !== null} />}
        {partners.loading && <Skeleton role="status" aria-label="Loading" className="h-16" />}
        {p && (
          <section className="space-y-3">
            <h3 className="font-medium">Who sees your photos</h3>
            {p.sharedWith.length > 0 && (
              <ul className="divide-y">
                {p.sharedWith.map((x) => (
                  <li key={x.userId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="font-medium">{people.name(x.userId)}</span> <span className="text-muted-foreground">since {dayOf(x.since)}</span>
                    </span>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(x.userId)}>
                      Stop sharing<span className="sr-only"> with {people.name(x.userId)}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <PersonPicker people={people} choices={people.others?.filter((o) => !p.sharedWith.some((x) => x.userId === o.id)) ?? []} busy={busy} label="Share your timeline with" action="Share all my photos" onPick={(id) => run(() => client.partners.add(orgId, id), `${people.name(id)} sees your photos now`)} />
          </section>
        )}
        {p && p.sharedBy.length > 0 && (
          <section className="space-y-3 border-t pt-5">
            <h3 className="font-medium">Whose photos you see</h3>
            <ul className="divide-y">
              {p.sharedBy.map((x) => (
                <li key={x.userId} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <Link className="font-medium underline-offset-2 hover:underline" href={`/orgs/${slug}/photos?partner=${encodeURIComponent(x.userId)}`}>
                    {people.name(x.userId)}
                  </Link>
                  <label className="flex items-center gap-3">
                    In my timeline
                    <Switch checked={x.inTimeline} disabled={busy} aria-label={`Photos of ${people.name(x.userId)} in my timeline`} onCheckedChange={(on) => void run(() => client.partners.setInTimeline(orgId, x.userId, on), on ? "Among your own photos now" : "No longer among your own photos")} />
                  </label>
                </li>
              ))}
            </ul>
          </section>
        )}
      </CardContent>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(on) => !on && setAsking(null)}
        title={`Stop sharing with ${asking ? people.name(asking) : ""}?`}
        description="Albums you share with them stay shared."
        confirmLabel="Stop sharing"
        onConfirm={async () => {
          await run(() => client.partners.remove(orgId, asking!), "Stopped sharing");
        }}
      />
    </Card>
  );
}

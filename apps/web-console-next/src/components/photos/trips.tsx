"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { FolderPlus, MapPinned } from "lucide-react";
import type { PhotoAsset, PhotoTrip } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Field, LoadError, Notice, PageHeader } from "./page-parts";
import { PhotoImage, pictureOf } from "./photo-image";
import { allPieces } from "./photo-rules";
import { photosErrorMessage } from "./photos";
import { plural } from "./storage";
import { photosKeys, usePhotosQuery } from "./storage-data";
import { Closer, Tick, TICKS, tripDays, tripHref, tripName, tripTitle, tripsKey, useTrips } from "./tidy";

/** What was found, over one of its photos, and a question. */
export function TripCard({ orgId, slug, trip }: { orgId: string; slug: string; trip: PhotoTrip }) {
  return (
    <Link href={tripHref(slug, trip)} className="group relative block h-52 overflow-hidden rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
      <PhotoImage orgId={orgId} assetId={trip.cover.id} part="preview" version={pictureOf(trip.cover)} alt="" className="h-full w-full" />
      <span className="absolute bottom-3 left-3 max-w-[calc(100%-1.5rem)] rounded-xl bg-background px-3.5 py-2">
        <span className="block font-semibold group-hover:underline">{tripTitle(trip)}</span>
        <span className="block text-sm text-muted-foreground">{plural(trip.count, "photo")}. Make an album?</span>
      </span>
    </Link>
  );
}

/** The newest journey that waits for an answer, and the way to the others. Nothing at all when there is none. */
export function TripOffer({ orgId, slug }: { orgId: string; slug: string }) {
  const trips = useTrips(orgId).data ?? [];
  if (trips.length === 0) return null;
  return (
    <section aria-label="A trip" className="max-w-xl space-y-2">
      <TripCard orgId={orgId} slug={slug} trip={trips[0]!} />
      {trips.length > 1 && (
        <Link href={`/orgs/${slug}/photos/trips`} className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4 sm:min-h-6">
          {plural(trips.length - 1, "more trip")}
        </Link>
      )}
    </section>
  );
}

export function Trips({ orgId, slug }: { orgId: string; slug: string }) {
  const trips = useTrips(orgId);
  return (
    <div className="space-y-6">
      <PageHeader title="Trips" />
      {trips.error && <LoadError what="your trips" error={trips.error} onRetry={trips.reload} stale={trips.data !== null} />}
      {trips.loading && <Skeleton role="status" aria-label="Looking for trips" className="h-52 max-w-xl rounded-2xl" />}
      {trips.data?.length === 0 && <EmptyState icon={MapPinned} title="No trips to look at" description="After a journey of a night or more, PixelRoll offers an album of it here." />}
      <ul className="grid gap-4 md:grid-cols-2">
        {trips.data?.map((t) => (
          <li key={t.firstDay}>
            <TripCard orgId={orgId} slug={slug} trip={t} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One journey: what of it goes into the album, and what the album is called. */
export function TripPage({ orgId, slug, days }: { orgId: string; slug: string; days: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const router = useRouter();
  const [firstDay, lastDay] = days.split("_") as [string, string | undefined];
  const known = /^\d{4}-\d\d-\d\d_\d{4}-\d\d-\d\d$/.test(days);
  const trip = usePhotosQuery(orgId, [...tripsKey, days], () => client.photoLibrary.trip(orgId, firstDay, lastDay!), { enabled: known, staleTime: Infinity });
  const [name, setName] = React.useState<string | null>(null);
  /** Of the journey all are in it at first, and of those that may be of it none. */
  const [turned, setTurned] = React.useState<ReadonlySet<string>>(new Set());
  const [closer, setCloser] = React.useState<PhotoAsset | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const made = React.useRef<{ id: string; name: string } | null>(null);

  const t = trip.data;
  if (!known || trip.error?.code === "not_found")
    return (
      <div className="space-y-6">
        <PageHeader title="Trip" />
        <EmptyState icon={MapPinned} title="This trip is not offered any more" description="It was answered for, or its photos have changed." primaryAction={{ label: "All albums", href: `/orgs/${slug}/albums` }} />
      </div>
    );
  if (!t)
    return (
      <div className="space-y-6">
        <PageHeader title="Trip" />
        {trip.error ? <LoadError what="this trip" error={trip.error} onRetry={trip.reload} /> : <Skeleton role="status" aria-label="Loading" className="h-64 w-full rounded-2xl" />}
      </div>
    );

  const goes = [...t.assetIds.filter((id) => !turned.has(id)), ...t.maybe.map((a) => a.id).filter((id) => turned.has(id))];
  const called = (name ?? tripName(t)).trim();
  const turn = (id: string) =>
    setTurned((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const answer = (answered: boolean) => client.photoLibrary.answerTrip(orgId, t.firstDay, t.lastDay, answered);
  // Of the list alone: this page keeps what it shows until it is left.
  const fresh = () => void Promise.all([qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), ...tripsKey], exact: true }), qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library", "albums"] })]);
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    const r = await wrap(work);
    setBusy(false);
    if (!r.ok) setProblem(photosErrorMessage(r.error.code, "Try again in a moment."));
  };
  const make = () =>
    attempt(async () => {
      // Made already, if adding to it is what failed the last time.
      const to = made.current?.name === called ? made.current : (made.current = await client.albums.create(orgId, { name: called }));
      const all = await allPieces(goes, 500, (some) => client.albums.addAssets(orgId, to.id, some));
      await answer(true);
      fresh();
      toast({ kind: "success", title: `${plural(all.flatMap((x) => x.added).length, "photo")} added to ${to.name}` });
      router.push(`/orgs/${slug}/albums/${to.id}`);
    });
  const no = () =>
    attempt(async () => {
      await answer(true);
      fresh();
      toast({
        kind: "success",
        title: "No album, and you won’t be asked again",
        action: { label: "Undo", onClick: () => void wrap(() => answer(false)).then((r) => (r.ok ? fresh() : toast({ kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") }))) },
      });
      router.push(`/orgs/${slug}/albums`);
    });
  const grid = (all: PhotoAsset[], sure: boolean) => (
    <ul className={TICKS}>
      {all.map((a) => (
        <Tick key={a.id} orgId={orgId} asset={a} picked={turned.has(a.id) !== sure} onTurn={() => turn(a.id)} onCloser={() => setCloser(a)} />
      ))}
    </ul>
  );
  const unseen = t.assetIds.length - t.assets.length;
  return (
    <div className="space-y-6">
      <PageHeader title={tripTitle(t)} description={tripDays(t)} />
      <form
        className="max-w-xl space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (called && goes.length && !busy) void make();
        }}
      >
        <Field id="trip-name" label="Album name">
          {(p) => <Input {...p} value={name ?? tripName(t)} maxLength={500} autoComplete="off" onChange={(e) => setName(e.target.value)} />}
        </Field>
        {problem && <Notice tone="error">{problem}</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={busy} disabled={!called || goes.length === 0}>
            {!busy && <FolderPlus aria-hidden />} Make album with {plural(goes.length, "photo")}
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void no()}>
            No album of this trip
          </Button>
        </div>
      </form>
      <section aria-label="Photos of this trip" className="space-y-3">
        {grid(t.assets, true)}
        {unseen > 0 && <p className="text-sm text-muted-foreground">The {plural(unseen, "photo")} before these go into the album too.</p>}
      </section>
      {t.maybe.length > 0 && (
        <section aria-label="Maybe" className="space-y-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">Maybe</h2>
            <p className="text-sm text-muted-foreground">Taken on those days. Where is not known.</p>
          </div>
          {grid(t.maybe, false)}
        </section>
      )}
      {closer && <Closer orgId={orgId} asset={closer} onClose={() => setCloser(null)} />}
    </div>
  );
}

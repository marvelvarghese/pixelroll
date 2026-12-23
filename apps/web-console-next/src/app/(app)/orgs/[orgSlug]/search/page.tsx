"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Search, SearchX, SlidersHorizontal, X } from "lucide-react";
import { useAlbumActs } from "@/components/photos/album-acts";
import { yearsAgo } from "@/components/photos/memories-strip";
import { MonthPicker, useMonths } from "@/components/photos/month-picker";
import { Field, LoadError, PageHeader } from "@/components/photos/page-parts";
import { PhotoImage } from "@/components/photos/photo-image";
import { ListSource } from "@/components/photos/photo-source";
import { PhotosPage } from "@/components/photos/photos-page";
import { PhotosView } from "@/components/photos/photos-view";
import { filtersOn, NO_SEARCH, readSearch, searchOf, writeSearch, type SearchForm } from "@/components/photos/search-query";
import { usePhotosQuery } from "@/components/photos/storage-data";
import { useTags } from "@/components/photos/tag-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/session";

export default function Page() {
  return <PhotosPage>{(org, slug) => <SearchPage orgId={org.id} slug={slug} />}</PhotosPage>;
}

function SearchPage({ orgId, slug }: { orgId: string; slug: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const asked = readSearch(params);
  const key = writeSearch(asked);
  const [f, setF] = React.useState(asked);
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    // A link to another search, or Back.
    const now = readSearch(new URLSearchParams(key));
    setF(now);
    // On a phone they would push what was found off the screen; the button has their number.
    if (window.innerWidth >= 640 && filtersOn(now) > 0) setOpen(true);
  }, [key]);

  const go = (next: SearchForm) => {
    const q = writeSearch(next);
    router.push(`/orgs/${slug}/search${q ? `?${q}` : ""}`);
  };
  const set = <K extends keyof SearchForm>(k: K, v: SearchForm[K]) => setF((was) => ({ ...was, [k]: v }));
  const on = filtersOn(asked);

  return (
    <div className="space-y-5">
      <PageHeader title="Search" description="By name, title, camera, place or tag. Every word has to match." />
      <form
        role="search"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          go(f);
        }}
      >
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input aria-label="Search your photos" type="search" className="pl-9" value={f.q} maxLength={200} onChange={(e) => set("q", e.target.value)} />
          </div>
          <Button type="button" variant="outline" className="h-11 sm:h-9" aria-expanded={open} aria-controls="search-filters" onClick={() => setOpen(!open)}>
            <SlidersHorizontal aria-hidden />
            <span className="sr-only sm:not-sr-only">Filters</span>
            {on > 0 && `(${on})`}
            {on > 0 && <span className="sr-only sm:hidden"> on</span>}
          </Button>
          <Button type="submit" className="h-11 px-3 sm:h-9 sm:px-4">
            Search
          </Button>
        </div>
        {open && <Filters orgId={orgId} f={f} set={set} onClear={() => go({ ...NO_SEARCH, q: f.q })} />}
      </form>
      {key ? <Results key={key} orgId={orgId} slug={slug} search={asked} /> : <Explore orgId={orgId} slug={slug} />}
    </div>
  );
}

function Filters({ orgId, f, set, onClear }: { orgId: string; f: SearchForm; set: <K extends keyof SearchForm>(k: K, v: SearchForm[K]) => void; onClear: () => void }) {
  const { client } = useSession();
  const cameras = usePhotosQuery(orgId, ["library", "suggest", "model"], () => client.photoLibrary.suggestions(orgId, "model"), { staleTime: 60_000 });
  const cities = usePhotosQuery(orgId, ["library", "suggest", "city"], () => client.photoLibrary.suggestions(orgId, "city"), { staleTime: 60_000 });
  const tags = useTags(orgId);
  const values = (all: string[] | undefined, now: string) => [...new Set([...(all ?? []), ...(now ? [now] : [])])];
  return (
    <div id="search-filters" className="grid gap-4 rounded-lg border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3">
      <Pick label="Kind" value={f.kind} any="Photos and videos" options={[{ value: "image", label: "Photos" }, { value: "video", label: "Videos" }]} onChange={(v) => set("kind", v as SearchForm["kind"])} />
      <Field id="search-from" label="Taken from">
        {(p) => <Input {...p} type="date" value={f.from} max={f.to || undefined} onChange={(e) => set("from", e.target.value)} />}
      </Field>
      <Field id="search-to" label="Taken until">
        {(p) => <Input {...p} type="date" value={f.to} min={f.from || undefined} onChange={(e) => set("to", e.target.value)} />}
      </Field>
      <Pick label="Camera" value={f.camera} any="Any camera" options={values(cameras.data?.map((c) => c.value), f.camera).map((value) => ({ value, label: value }))} onChange={(v) => set("camera", v)} />
      <Pick
        label="Town"
        value={f.city}
        any="Anywhere"
        options={values(cities.data?.map((c) => c.value), f.city).map((value) => ({ value, label: value }))}
        onChange={(v) => {
          set("city", v);
          set("country", "");
        }}
      />
      <Pick label="Tag" value={f.tag} any="Any or none" options={values(tags.data?.map((t) => t.name), f.tag).map((value) => ({ value, label: value }))} onChange={(v) => set("tag", v)} />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 sm:col-span-2 lg:col-span-3">
        <Tick id="search-favourite" label="Favourites only" checked={f.favourite} onChange={(v) => set("favourite", v)} />
        <Tick id="search-loose" label="In no album" checked={f.loose} onChange={(v) => set("loose", v)} />
        {filtersOn(f) > 0 && (
          <Button type="button" variant="ghost" size="sm" onClick={onClear}>
            <X aria-hidden /> Clear filters
          </Button>
        )}
      </div>
    </div>
  );
}

function Tick({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <span className="flex min-h-9 items-center gap-2 text-sm">
      <Checkbox id={id} checked={checked} onCheckedChange={onChange} className="h-5 w-5" />
      <label htmlFor={id}>{label}</label>
    </span>
  );
}

const ANY = "any";
function Pick({ label, value, any, options, onChange }: { label: string; value: string; any: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  const id = React.useId();
  // The control's own values are numbers, for what a photo says can be any text, "any" too.
  const at = options.findIndex((o) => o.value === value);
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium leading-none">
        {label}
      </label>
      <Select value={value && at >= 0 ? String(at) : ANY} onValueChange={(v) => onChange(v === ANY ? "" : options[Number(v)]!.value)}>
        <SelectTrigger id={id} className="h-11 sm:h-9">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-h-72">
          <SelectItem value={ANY}>{any}</SelectItem>
          {options.map((o, i) => (
            <SelectItem key={o.value} value={String(i)}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function Results({ orgId, slug, search }: { orgId: string; slug: string; search: SearchForm }) {
  const { client } = useSession();
  // `key` on this part makes a new one for each search.
  const [what] = React.useState(() => searchOf(search)!);
  const source = React.useMemo(
    () => new ListSource({ byMonth: true, page: (cursor) => client.photoLibrary.search(orgId, { ...what, collapseStacks: true, limit: 200, ...(cursor ? { cursor } : {}) }), keep: (a) => !a.trashedAt && a.visibility === "timeline" && (!what.favourite || a.favourite) }),
    [client, orgId, what],
  );
  const months = useMonths(source);
  const albums = useAlbumActs(orgId, slug);
  return (
    <>
      <PhotosView orgId={orgId} slug={slug} source={source} view="search" label="Photos found" toolbar={<MonthPicker source={source} months={months} />} gridRef={months.grid} onSection={months.setAt} act={albums.act} empty={<EmptyState icon={SearchX} title="No photos found" description="Try fewer words, or take away a filter. Photos in the archive, locked ones and the trash are not searched." />} />
      {albums.dialogs}
    </>
  );
}

/** Before anything is asked for: what there is to look for. */
function Explore({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const places = usePhotosQuery(orgId, ["library", "places"], () => client.photoLibrary.places(orgId));
  const tags = useTags(orgId);
  const kept = usePhotosQuery(orgId, ["library", "memories", "kept"], () => client.photoLibrary.savedMemories(orgId));
  const at = `/orgs/${slug}`;
  if (places.loading || tags.loading) {
    return (
      <div role="status" aria-label="Loading" className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="aspect-square w-full rounded-lg" />
        ))}
      </div>
    );
  }
  const nothing = !places.error && !tags.error && !places.data?.length && !tags.data?.length && !kept.data?.length;
  if (nothing) return <EmptyState icon={Search} title="Nothing to look through yet" description="Places and tags show up here once your photos have them." />;
  return (
    <div className="space-y-8">
      {places.error && <LoadError what="places" error={places.error} onRetry={places.reload} />}
      {places.data && places.data.length > 0 && (
        <Covers title="Places">
          {places.data.map((p) => (
            <Cover key={`${p.country}/${p.state}/${p.city}`} orgId={orgId} assetId={p.coverAssetId} title={p.city ?? p.state ?? p.countryName} below={p.city ? p.countryName : ""} count={p.count} href={`${at}/search?${new URLSearchParams({ ...(p.city ? { city: p.city } : {}), country: p.country })}`} />
          ))}
        </Covers>
      )}
      {kept.data && kept.data.length > 0 && (
        <Covers title="Memories you kept">
          {kept.data.filter((m) => m.assets.length > 0).map((m) => (
            <Cover key={m.day} orgId={orgId} assetId={m.assets[0]!.id} title={yearsAgo(m.day)} below={m.day} count={m.assets.length} href={`${at}/photos/memories/${m.day}`} />
          ))}
        </Covers>
      )}
      {tags.error && <LoadError what="your tags" error={tags.error} onRetry={tags.reload} />}
      {tags.data && tags.data.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Your tags</h2>
          <ul className="flex flex-wrap gap-2">
            {tags.data.map((t) => (
              <li key={t.id}>
                <Link className="flex min-h-9 items-center rounded-full border px-3.5 text-sm [overflow-wrap:anywhere] hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={`${at}/search?${new URLSearchParams({ tag: t.name })}`}>
                  {t.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Covers({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">{title}</h2>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">{children}</ul>
    </section>
  );
}

function Cover({ orgId, assetId, title, below, count, href }: { orgId: string; assetId: string; title: string; below: string; count: number; href: string }) {
  return (
    <li>
      <Link href={href} className="group block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        <PhotoImage orgId={orgId} assetId={assetId} alt="" className="aspect-square w-full rounded-lg" />
        <span className="mt-1.5 block truncate text-sm font-medium group-hover:underline">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {[below, count.toLocaleString("en-US")].filter(Boolean).join(" · ")}
          <span className="sr-only"> photos</span>
        </span>
      </Link>
    </li>
  );
}

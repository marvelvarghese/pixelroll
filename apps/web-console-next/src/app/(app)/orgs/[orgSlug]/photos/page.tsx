"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Images, Upload, ImageOff } from "lucide-react";
import type { PhotoAsset, PhotosLibrary, TimelineBucket } from "@saas/contracts/photos";
import type { PixelRoll } from "@saas/sdk";
import { OrgScope } from "@/components/shell/org-scope";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/cn";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { UPLOAD_TYPES, bucketLabel, copiesLabel, copiesTone, photosErrorMessage, totalPhotos } from "@/components/photos/photos";

export default function PhotosPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} />}</OrgScope>;
}

function Inner({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const [library, setLibrary] = React.useState<PhotosLibrary | null>(null);
  const [buckets, setBuckets] = React.useState<TimelineBucket[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [progress, setProgress] = React.useState<string | null>(null);
  const [version, setVersion] = React.useState(0);
  const input = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    void (async () => {
      const setup = await wrap(() => client.photos.setup(orgId));
      if (!setup.ok) return setError(setup.error.message);
      const lib = setup.data.libraries[0] ?? null;
      setLibrary(lib);
      if (!lib) return setBuckets([]);
      const b = await wrap(() => client.photos.buckets(orgId, lib.id));
      if (b.ok) setBuckets(b.data);
      else setError(b.error.message);
    })();
  }, [client, orgId, version]);

  const upload = async (files: FileList | null) => {
    if (!files || !library) return;
    setError(null);
    const list = Array.from(files);
    let done = 0;
    let dup = 0;
    for (const f of list) {
      setProgress(`Uploading ${done + 1} of ${list.length}: ${f.name}`);
      const r = await wrap(() => client.photos.upload(orgId, library.id, f, { filename: f.name, takenAt: new Date(f.lastModified).toISOString() }));
      if (!r.ok) {
        setError(`${f.name}: ${photosErrorMessage(r.error.code, r.error.message)}`);
        if (r.error.code === "no_connections") break;
        continue;
      }
      done++;
      if (r.data.duplicate) dup++;
    }
    setProgress(done ? `Uploaded ${done} ${done === 1 ? "photo" : "photos"}${dup ? ` (${dup} already in the library)` : ""}.` : null);
    if (input.current) input.current.value = "";
    setVersion((v) => v + 1);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Photos</h1>
          <p className="text-sm text-muted-foreground">
            {buckets ? `${totalPhotos(buckets)} photos` : "Your library"}, stored on your own <Link className="underline" href={`/orgs/${slug}/storage`}>storage</Link>.
          </p>
        </div>
        <div>
          <input ref={input} type="file" multiple accept={UPLOAD_TYPES} className="sr-only" id="photo-upload" onChange={(e) => void upload(e.target.files)} />
          <Button asChild disabled={!library}>
            <label htmlFor="photo-upload" className="cursor-pointer">
              <Upload className="mr-2 h-4 w-4" />
              Upload
            </label>
          </Button>
        </div>
      </div>

      {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">{error}</div>}
      {progress && <div role="status" className="rounded-md border px-4 py-3 text-sm">{progress}</div>}

      {buckets === null ? (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-7">
          {Array.from({ length: 14 }, (_, i) => (
            <Skeleton key={i} className="aspect-square w-full" />
          ))}
        </div>
      ) : buckets.length === 0 ? (
        <EmptyState
          icon={Images}
          title="No photos yet"
          description="Connect your storage, then upload. Each photo is kept on your primary and on every backup."
          primaryAction={{ label: "Set up storage", href: `/orgs/${slug}/storage` }}
        />
      ) : (
        library &&
        buckets.map((b) => <Bucket key={`${b.bucket}-${version}`} client={client} orgId={orgId} libraryId={library.id} bucket={b} />)
      )}
    </div>
  );
}

function Bucket({ client, orgId, libraryId, bucket }: { client: PixelRoll; orgId: string; libraryId: string; bucket: TimelineBucket }) {
  const [assets, setAssets] = React.useState<PhotoAsset[] | null>(null);
  React.useEffect(() => {
    void wrap(() => client.photos.bucket(orgId, libraryId, bucket.bucket)).then((r) => setAssets(r.ok ? r.data.data : []));
  }, [client, orgId, libraryId, bucket.bucket]);
  return (
    <section aria-label={bucketLabel(bucket.bucket)} className="space-y-2">
      <h2 className="text-sm font-medium text-muted-foreground">
        {bucketLabel(bucket.bucket)} · {bucket.count}
      </h2>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-7">
        {(assets ?? []).map((a) => (
          <Tile key={a.id} client={client} orgId={orgId} asset={a} />
        ))}
        {assets === null && Array.from({ length: Math.min(bucket.count, 7) }, (_, i) => <Skeleton key={i} className="aspect-square w-full" />)}
      </div>
    </section>
  );
}

function Tile({ client, orgId, asset }: { client: PixelRoll; orgId: string; asset: PhotoAsset }) {
  const [src, setSrc] = React.useState<string | null>(null);
  const [missing, setMissing] = React.useState(false);
  React.useEffect(() => {
    let url: string | null = null;
    let alive = true;
    void client.photos
      .file(orgId, asset.id, "thumbnail")
      .then((blob) => {
        url = URL.createObjectURL(blob);
        if (alive) setSrc(url);
      })
      .catch(() => alive && setMissing(true));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, orgId, asset.id]);
  const tone = copiesTone(asset.copies);
  return (
    <figure className="group relative overflow-hidden rounded-md bg-muted">
      {src ? (
        <img src={src} alt={asset.originalName ?? "Photo"} className="aspect-square w-full object-cover" />
      ) : (
        <div className="flex aspect-square w-full items-center justify-center text-muted-foreground">
          {missing ? <ImageOff className="h-5 w-5" aria-label="Thumbnail not ready" /> : <Skeleton className="h-full w-full" />}
        </div>
      )}
      <figcaption
        className={cn(
          "absolute bottom-1 left-1 rounded px-1.5 py-0.5 text-[10px] font-medium",
          tone === "ok" && "bg-black/60 text-white",
          tone === "warn" && "bg-warning text-warning-foreground",
          tone === "bad" && "bg-destructive text-destructive-foreground",
        )}
      >
        {copiesLabel(asset.copies)}
      </figcaption>
    </figure>
  );
}

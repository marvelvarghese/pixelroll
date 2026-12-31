"use client";

import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, CalendarDays, FileImage, Folder, MapPin, Pencil, ShieldAlert, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import type { PhotoAsset, PhotoAssetDetail, PhotoReplica } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import type { AsyncState } from "@/lib/query";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { cameraText, dayHere, dayOf, exposureText, fileText, placeText, takenText } from "./describe";
import { LoadError, Notice } from "./page-parts";
import { isTheirs, mayEdit, type Who } from "./photo-rules";
import { saveBlob } from "./save-file";
import { copiesLabel, copiesTone, photosErrorMessage } from "./photos";
import { REPAIR_REASONS } from "./storage";
import { photosKeys, useConnections } from "./storage-data";
import { useSealed, useBare } from "./vault";
import type { SealedMetadata } from "@saas/sdk";

/** What is known of a photo: when, where, with what, and where its copies are. */
export function PhotoDetails({ orgId, slug, asset, detail, who, onEdit, onTag }: { orgId: string; slug: string; asset: PhotoAsset; detail: AsyncState<PhotoAssetDetail>; who: Who; onEdit: () => void; onTag: () => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const sealed = useSealed(asset);
  const bare = useBare(asset);
  // What the server cannot know of an encrypted photo was read when it was added, and is opened here.
  const d = detail.data ? withSealed(detail.data.details, sealed) : undefined;
  const own = isTheirs(asset, who);
  const edit = mayEdit(asset, who) && asset.trashedAt === null;
  const original = async () => {
    const r = await wrap(() => client.photos.file(orgId, asset.id, "original"));
    if (r.ok) saveBlob(r.data, asset.originalName ?? "photo");
    else toast({ kind: "error", title: "Could not read the original", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
  };
  const untag = async (tag: { id: string; name: string }) => {
    const r = await wrap(() => client.photoLibrary.unassignTags(orgId, [tag.id], [asset.id]));
    if (r.ok && r.data.refused.length) toast({ kind: "warning", title: "This photo is not yours to change" });
    else if (r.ok) void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library"] });
    else toast({ kind: "error", title: "Could not remove the tag", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
  };
  return (
    <div className="space-y-6 text-sm">
      <div className="space-y-1">
        <div className="flex items-start justify-between gap-2">
          <h2 className="break-words text-base font-semibold [overflow-wrap:anywhere]">{d?.title || sealed?.name || asset.originalName || dayOf(asset.takenAt)}</h2>
          {edit && (
            <Button variant="ghost" size="icon" className="-mr-2 -mt-1.5 shrink-0" aria-label="Edit date and details" onClick={onEdit}>
              <Pencil />
            </Button>
          )}
        </div>
        {d?.description && <p className="whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{d.description}</p>}
      </div>

      {bare && (
        <Notice tone="warning" title="This photo is not encrypted">
          Its library is. PixelRoll’s server can see this photo, and it may not have come from you or the people in the library.
        </Notice>
      )}
      {detail.error && !detail.data ? (
        <LoadError what="the details" error={detail.error} onRetry={detail.reload} />
      ) : (
        <dl className="space-y-4">
          <Fact icon={CalendarDays} name="Taken">
            {takenText(asset, d)}
            {d?.timeZone && <span className="block text-xs text-muted-foreground">Time zone {d.timeZone}</span>}
          </Fact>
          {!d && <Skeleton className="h-16 w-full" />}
          {d && (cameraText(d) || exposureText(d)) && (
            <Fact icon={Camera} name="Camera">
              {cameraText(d)}
              {[d.lensModel, exposureText(d)].filter(Boolean).map((t) => (
                <span key={t} className="block text-xs text-muted-foreground">
                  {t}
                </span>
              ))}
            </Fact>
          )}
          {d?.place && (
            <Fact icon={MapPin} name="Place">
              {d.place.city && own ? (
                <Link className="underline underline-offset-2 hover:no-underline" href={`/orgs/${slug}/search?${new URLSearchParams({ city: d.place.city, ...(d.place.country ? { country: d.place.country } : {}) })}`}>
                  {placeText(d.place)}
                </Link>
              ) : (
                placeText(d.place)
              )}
            </Fact>
          )}
          <Fact icon={FileImage} name="File">
            <span className="[overflow-wrap:anywhere]">{sealed?.name ?? asset.originalName ?? (asset.encrypted ? "Encrypted" : "No name")}</span>
            <span className="block text-xs text-muted-foreground">{fileText(asset.encrypted ? { ...asset, mime: sealed?.mime ?? "", sizeBytes: asset.encrypted.plainBytes } : asset)}</span>
          </Fact>
          {asset.edit && (
            <Fact icon={SlidersHorizontal} name="Edited">
              Edited {dayHere(asset.edit.updatedAt)}
              <button type="button" className="block min-h-6 text-xs underline underline-offset-2 hover:no-underline" onClick={() => void original()}>
                Download the original
              </button>
            </Fact>
          )}
          {d?.folder && (
            <Fact icon={Folder} name="Came from">
              <span className="[overflow-wrap:anywhere]">{d.folder}</span>
            </Fact>
          )}
        </dl>
      )}

      {own && d && asset.trashedAt === null && (edit || d.tags.length > 0) && (
        <section aria-label="Tags" className="space-y-2">
          <h3 className="font-medium">Tags</h3>
          <ul className="flex flex-wrap gap-1.5">
            {d.tags.map((t) => (
              <li key={t.id} className="flex items-center rounded-full border text-xs">
                <Link className={cn("py-1.5 pl-3 [overflow-wrap:anywhere] hover:underline", !edit && "pr-3")} href={`/orgs/${slug}/search?${new URLSearchParams({ tag: t.name })}`}>
                  {t.name}
                </Link>
                {edit && <button type="button" aria-label={`Remove the tag ${t.name}`} onClick={() => void untag(t)} className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <X className="h-3 w-3" aria-hidden />
                </button>}
              </li>
            ))}
            {edit && (
              <li>
                <Button variant="outline" size="sm" className="h-7 rounded-full" onClick={onTag}>
                  Add tags
                </Button>
              </li>
            )}
          </ul>
        </section>
      )}

      {own && <Copies orgId={orgId} slug={slug} asset={asset} replicas={d?.replicas ?? null} />}
    </div>
  );
}

/** A person's own words and corrections come before what was in the file. */
function withSealed(d: PhotoAssetDetail["details"], s: SealedMetadata | null): PhotoAssetDetail["details"] {
  if (!s) return d;
  const text = (k: string) => (typeof s[k] === "string" ? { [k]: s[k] } : {});
  const count = (k: string) => (typeof s[k] === "number" ? { [k]: s[k] } : {});
  const gps = s.gps as { lat?: unknown; lon?: unknown } | undefined;
  const place = typeof gps?.lat === "number" && typeof gps.lon === "number" ? { place: { lat: gps.lat, lon: gps.lon } } : {};
  const known = Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null && v !== undefined));
  return { ...text("title"), ...text("description"), ...text("make"), ...text("model"), ...text("lensModel"), ...text("exposureTime"), ...text("localTime"), ...text("timeZone"), ...count("fNumber"), ...count("iso"), ...count("focalLength"), ...place, ...known } as PhotoAssetDetail["details"];
}

function Fact({ icon: Icon, name, children }: { icon: typeof Camera; name: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="shrink-0">
        <Icon className="mt-0.5 h-4 w-4 text-muted-foreground" aria-hidden />
        <span className="sr-only">{name}</span>
      </dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

const COPY_STATE: Record<PhotoReplica["state"], string> = { ok: "Good", pending: "Being copied", draining: "About to leave", suspect: "Damaged", missing: "Missing" };
const BAD: PhotoReplica["state"][] = ["suspect", "missing"];

/** Where a photo's copies are, and when each was last looked at. */
function Copies({ orgId, slug, asset, replicas }: { orgId: string; slug: string; asset: PhotoAsset; replicas: PhotoReplica[] | null }) {
  const connections = useConnections(orgId);
  const tone = copiesTone(asset.copies);
  const nameOf = (id: string) => connections.data?.find((c) => c.id === id)?.label ?? (connections.data ? "A connection that was removed" : connections.error ? "A connection" : "…");
  return (
    <section aria-label="Copies" className="space-y-2">
      <h3 className="flex items-center gap-2 font-medium">
        {tone === "ok" ? <ShieldCheck className="h-4 w-4 text-success-text" aria-hidden /> : <ShieldAlert className={tone === "bad" ? "h-4 w-4 text-destructive-text" : "h-4 w-4 text-warning-text"} aria-hidden />}
        {copiesLabel(asset.copies)}
      </h3>
      {asset.copies.reason && tone !== "ok" && <p className="text-xs text-muted-foreground">{REPAIR_REASONS[asset.copies.reason].help}</p>}
      {asset.copies.lockedUntil && <p className="text-xs text-muted-foreground">One copy is locked. Its storage lets nobody delete it before {dayHere(asset.copies.lockedUntil)}.</p>}
      {asset.copies.shards && (
        <p className="text-xs text-muted-foreground">
          Kept in pieces: {asset.copies.shards.held} of {asset.copies.shards.wanted} are there, and any {asset.copies.shards.needed} give the photo back.
        </p>
      )}
      {replicas && replicas.length > 0 && (
        <ul className="divide-y rounded-md border">
          {replicas.map((r, i) => (
            <li key={`${r.connectionId}-${i}`} className="px-3 py-2">
              <Link className="font-medium underline-offset-2 hover:underline" href={`/orgs/${slug}/storage/${r.connectionId}`}>
                {nameOf(r.connectionId)}
              </Link>
              <span className="block text-xs text-muted-foreground">
                <span className={BAD.includes(r.state) ? "font-medium text-destructive-text" : ""}>{COPY_STATE[r.state]}</span> · {r.verifiedAt ? `checked ${dayOf(r.verifiedAt)}` : "not checked yet"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

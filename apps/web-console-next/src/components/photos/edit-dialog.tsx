"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AssetUpdate, PhotoAsset, PhotoAssetDetail } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { readPlace } from "./describe";
import { Field, LoadError, Notice } from "./page-parts";
import { photosErrorMessage } from "./photos";
import { photosKeys, usePhotosQuery } from "./storage-data";

export function usePhotoDetail(orgId: string, assetId: string | null) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["library", "asset", assetId], () => client.photos.asset(orgId, assetId!), { enabled: assetId !== null, poll: (a) => (a?.thumbnail === "pending" ? 3000 : false) });
}

/** Corrects what a photo says of itself. The file is not touched. */
export function EditDialog({ orgId, photo, onClose, onDone }: { orgId: string; photo: PhotoAsset; onClose: () => void; onDone: (now: PhotoAsset) => void }) {
  const detail = usePhotoDetail(orgId, photo.id);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit date and details</DialogTitle>
          <DialogDescription>PixelRoll shows and sorts the photo by these. The file on your storage stays as it is.</DialogDescription>
        </DialogHeader>
        {detail.data ? <Form orgId={orgId} photo={detail.data} onClose={onClose} onDone={onDone} /> : detail.error ? <LoadError what="this photo" error={detail.error} onRetry={detail.reload} /> : <Skeleton className="h-64 w-full" />}
      </DialogContent>
    </Dialog>
  );
}

const placeOf = (d: PhotoAssetDetail["details"]) => (d.place ? `${d.place.lat}, ${d.place.lon}` : "");

function Form({ orgId, photo, onClose, onDone }: { orgId: string; photo: PhotoAssetDetail; onClose: () => void; onDone: (now: PhotoAsset) => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const d = photo.details;
  const was = { title: d.title ?? "", description: d.description ?? "", local: (d.localTime ?? photo.takenAt).slice(0, 19), zone: d.timeZone ?? "+00:00", place: placeOf(d) };
  const [f, setF] = React.useState(was);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [wrong, setWrong] = React.useState<{ local?: string; zone?: string; place?: string }>({});
  const set = (k: keyof typeof was) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const place = readPlace(f.place);
    const found = {
      ...(/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(f.local) ? {} : { local: "Enter a date and a time." }),
      ...(/^[+-](0\d|1[0-4]):[0-5]\d$/.test(f.zone.trim()) ? {} : { zone: "Enter it as +05:30 or -08:00." }),
      ...(place === undefined ? { place: "Enter latitude and longitude, as in 27.7172, 85.3240." } : {}),
    };
    setWrong(found);
    if (Object.keys(found).length) return;
    const change: AssetUpdate = {
      ...(f.title === was.title ? {} : { title: f.title.trim() || null }),
      ...(f.description === was.description ? {} : { description: f.description.trim() || null }),
      ...(f.local === was.local && f.zone === was.zone ? {} : { takenAt: `${f.local.length === 16 ? `${f.local}:00` : f.local.slice(0, 19)}${f.zone.trim()}` }),
      ...(f.place === was.place ? {} : { place: place! }),
    };
    if (Object.keys(change).length === 0) return onClose();
    setBusy(true);
    setProblem(null);
    const r = await wrap(() => client.photoLibrary.update(orgId, [photo.id], change));
    setBusy(false);
    if (!r.ok) return setProblem(photosErrorMessage(r.error.code, "Could not save. Check what you entered."));
    if (!r.data.assets[0]) return setProblem("This photo is not yours to change.");
    void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library"] });
    toast({ kind: "success", title: "Saved" });
    onDone(r.data.assets[0]);
    onClose();
  };

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-4" noValidate>
      {photo.encrypted && <Notice tone="warning">The photo is encrypted, but what you write here is not. PixelRoll can read it.</Notice>}
      <Field id="photo-title" label="Title">
        {(p) => <Input {...p} value={f.title} maxLength={500} onChange={set("title")} />}
      </Field>
      <Field id="photo-description" label="Description">
        {(p) => <Textarea {...p} value={f.description} maxLength={5000} rows={3} onChange={set("description")} />}
      </Field>
      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <Field id="photo-taken" label="Taken" error={wrong.local}>
          {(p) => <Input {...p} type="datetime-local" step={1} value={f.local} onChange={set("local")} />}
        </Field>
        <Field id="photo-zone" label="Time zone" error={wrong.zone}>
          {(p) => <Input {...p} value={f.zone} onChange={set("zone")} />}
        </Field>
      </div>
      <Field id="photo-place" label="Place" error={wrong.place} hint="Latitude and longitude. Empty: no place.">
        {(p) => <Input {...p} value={f.place} onChange={set("place")} autoComplete="off" />}
      </Field>
      {problem && <Notice tone="error">{problem}</Notice>}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" loading={busy}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

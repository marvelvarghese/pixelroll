"use client";

import * as React from "react";
import type { CameraFolder, StorageConnection } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Field, LoadError, Notice } from "./page-parts";
import { useStorageAction, usePhotosQuery, useTenant } from "./storage-data";
import { useSession } from "@/lib/session";

const WHY: Record<NonNullable<CameraFolder["reason"]>, string> = {
  library_forbidden: "Whoever set it up may no longer add photos to the library.",
  library_encrypted: "The library is encrypted now, and takes only what is encrypted on a device.",
  not_a_manager: "Whoever set it up is no longer an owner or admin.",
  connection_removed: "The storage was removed.",
};
const PROBLEM: Record<string, string> = {
  conflict: "That folder is set up for this library already.",
  validation_failed: "That is not a folder PixelRoll can use. Write its path, such as Pictures/Camera Roll.",
  limit_reached: "This workspace has as many camera folders as it can have. Remove one first.",
  library_forbidden: "You may not add photos to that library.",
};

/** Folders a phone's own cloud app fills: long videos, which the Immich app cannot send, come in from there. */
export function CameraFoldersCard({ orgId, connection: c }: { orgId: string; connection: StorageConnection }) {
  const { client } = useSession();
  const { busy, problem, run } = useStorageAction(orgId);
  const all = usePhotosQuery(orgId, ["storage", "camera-folders"], () => client.photoUploads.cameraFolders(orgId));
  const libraries = useTenant(orgId).data?.libraries.filter((l) => l.role !== "viewer" && !l.encryption) ?? [];
  const [folder, setFolder] = React.useState("");
  const [chosen, setChosen] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<CameraFolder | null>(null);
  const libraryId = chosen ?? libraries.find((l) => l.role === "owner")?.id ?? "";
  const here = all.data?.filter((f) => f.connectionId === c.id);
  const nameOf = (id: string) => libraries.find((l) => l.id === id)?.name ?? "somebody’s library";
  return (
    <Card>
      <CardHeader>
        <CardTitle>Camera folders</CardTitle>
        <CardDescription>The Immich app cannot send videos over 95 MB. If your phone uploads its camera to a folder here with this service’s own app, PixelRoll takes the large ones from it. It only reads the folder.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {all.error && <LoadError what="the camera folders" error={all.error} onRetry={all.reload} stale={all.data !== null} />}
        {all.loading && <Skeleton role="status" aria-label="Loading" className="h-10" />}
        {here && here.length > 0 && (
          <ul aria-label="Camera folders" className="divide-y">
            {here.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-3 py-2">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="font-medium [overflow-wrap:anywhere]">{f.folder}</p>
                  <p className="text-xs text-muted-foreground">
                    Into {nameOf(f.libraryId)}. {f.state === "on" ? (f.checkedAt ? `Last looked at ${new Date(f.checkedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.` : "Looked at every ten minutes.") : null}
                  </p>
                  {f.state === "stopped" && <p className="text-xs font-medium text-warning-text">Stopped. {f.reason ? WHY[f.reason] : ""} Remove it and add it again.</p>}
                </div>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(f)}>
                  Remove<span className="sr-only"> {f.folder}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {problem && <Notice tone="error">{PROBLEM[problem.code] ?? problem.text}</Notice>}
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!folder.trim() || !libraryId) return;
            const r = await run(() => client.photoUploads.addCameraFolder(orgId, { connectionId: c.id, folder: folder.trim(), libraryId }), "Added. Large videos in it show up in the library.");
            if (r.ok) setFolder("");
          }}
        >
          <Field id="camera-folder" label="Folder" hint="As in Pictures/Camera Roll, or Camera Uploads.">
            {(p) => <Input {...p} value={folder} maxLength={500} autoComplete="off" onChange={(e) => setFolder(e.target.value)} />}
          </Field>
          {libraries.length > 1 && (
            <Field id="camera-library" label="Its videos go to">
              {(p) => (
                <Select value={libraryId} onValueChange={setChosen}>
                  <SelectTrigger {...p}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {libraries.map((l) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          )}
          <Button type="submit" variant="outline" disabled={busy || !folder.trim() || !libraryId}>
            Add folder
          </Button>
        </form>
      </CardContent>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(on) => !on && setAsking(null)}
        title="Stop using this folder?"
        description="New videos in it are no longer taken. The folder, its files and the photos it brought stay."
        resourceName={asking?.folder}
        confirmLabel="Remove"
        onConfirm={async () => void (await run(() => client.photoUploads.removeCameraFolder(orgId, asking!.id), "Removed."))}
      />
    </Card>
  );
}

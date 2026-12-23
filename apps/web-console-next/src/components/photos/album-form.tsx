"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PhotoAlbum } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Field, Notice } from "./page-parts";
import { photosErrorMessage } from "./photos";
import { photosKeys } from "./storage-data";

/** A new album, or an album's name and how it is shown. */
export function AlbumForm({ orgId, album, onClose, onSaved }: { orgId: string; album?: PhotoAlbum; onClose: () => void; onSaved: (a: PhotoAlbum) => void }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const [name, setName] = React.useState(album?.name ?? "");
  const [description, setDescription] = React.useState(album?.description ?? "");
  const [order, setOrder] = React.useState<"asc" | "desc">(album?.order ?? "desc");
  const [activity, setActivity] = React.useState(album?.activity ?? true);
  const [busy, setBusy] = React.useState(false);
  const [wrong, setWrong] = React.useState<string>();
  const [problem, setProblem] = React.useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setWrong("Give it a name.");
    setBusy(true);
    setProblem(null);
    const r = await wrap(() => (album ? client.albums.update(orgId, album.id, { name: name.trim(), description: description.trim(), order, activity }) : client.albums.create(orgId, { name: name.trim(), description: description.trim() })));
    setBusy(false);
    if (!r.ok) return setProblem(photosErrorMessage(r.error.code, "Could not save the album."));
    void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library", "albums"] });
    onSaved(r.data);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(on) => !on && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{album ? "Album settings" : "New album"}</DialogTitle>
          <DialogDescription>{album ? "Everyone who sees the album sees its name and description." : "Only you see it until you share it."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void save(e)} noValidate className="space-y-4">
          <Field id="album-name" label="Name" error={wrong}>
            {(p) => <Input {...p} value={name} maxLength={500} autoComplete="off" onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field id="album-description" label="Description">
            {(p) => <Textarea {...p} value={description} maxLength={5000} rows={3} onChange={(e) => setDescription(e.target.value)} />}
          </Field>
          {album && (
            <>
              <Field id="album-order" label="Order">
                {(p) => (
                  <Select value={order} onValueChange={(v) => setOrder(v as "asc" | "desc")}>
                    <SelectTrigger {...p}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="desc">Newest first</SelectItem>
                      <SelectItem value="asc">Oldest first</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </Field>
              <span className="flex items-center gap-3 text-sm">
                <Checkbox id="album-activity" checked={activity} onCheckedChange={setActivity} className="h-5 w-5" />
                <label htmlFor="album-activity">People can like and comment</label>
              </span>
            </>
          )}
          {problem && <Notice tone="error">{problem}</Notice>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {album ? "Save" : "Create album"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

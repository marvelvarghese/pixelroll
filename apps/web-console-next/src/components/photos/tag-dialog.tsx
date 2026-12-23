"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PhotoAsset } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Field, LoadError, Notice } from "./page-parts";
import { allPieces, doneText } from "./photo-rules";
import { photosErrorMessage } from "./photos";
import { plural } from "./storage";
import { photosKeys, usePhotosQuery } from "./storage-data";

export function useTags(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["library", "tags"], () => client.photoLibrary.tags(orgId));
}

/** Tags for some photos: any this person has, and new ones. */
export function TagDialog({ orgId, photos, onClose, onDone }: { orgId: string; photos: PhotoAsset[]; onClose: () => void; onDone: (ids: string[]) => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const tags = useTags(orgId);
  const [chosen, setChosen] = React.useState<ReadonlySet<string>>(new Set());
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    const r = await wrap(async () => {
      const ids = [...chosen];
      if (text.trim()) ids.push((await client.photoLibrary.createTag(orgId, { name: text.trim() })).id);
      const refused = new Set<string>();
      for (const some of [ids.slice(0, 20), ids.slice(20, 40)].filter((x) => x.length)) for (const x of await allPieces(photos.map((p) => p.id), 500, (part) => client.photoLibrary.assignTags(orgId, some, part))) for (const id of x.refused) refused.add(id);
      return refused.size;
    });
    setBusy(false);
    void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library"] });
    if (!r.ok) return setProblem(photosErrorMessage(r.error.code, "Could not save the tags."));
    toast({ kind: r.data === photos.length ? "warning" : "success", title: doneText("tag", photos.length - r.data, r.data) });
    onDone(photos.map((p) => p.id));
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add tags</DialogTitle>
          <DialogDescription>To {plural(photos.length, "photo")}. Only you see your tags.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void save(e)} className="space-y-4">
          {tags.loading && <Skeleton role="status" aria-label="Loading" className="h-9 w-full" />}
          {tags.error && !tags.data && <LoadError what="your tags" error={tags.error} onRetry={tags.reload} />}
          {tags.data && tags.data.length > 0 && (
            <fieldset>
              <legend className="mb-2 text-sm font-medium">Your tags</legend>
              <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto p-0.5">
                {tags.data.map((t) => (
                  <label key={t.id} className="flex min-h-8 cursor-pointer items-center rounded-full border px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/10 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={chosen.has(t.id)}
                      onChange={(e) => {
                        const next = new Set(chosen);
                        if (e.target.checked) next.add(t.id);
                        else next.delete(t.id);
                        setChosen(next);
                      }}
                    />
                    <span className="break-all">{t.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <Field id="new-tag" label="New tag" hint="Use / for a tag inside another, as in Places/Nepal.">
            {(p) => <Input {...p} value={text} maxLength={500} autoComplete="off" onChange={(e) => setText(e.target.value)} />}
          </Field>
          {problem && <Notice tone="error">{problem}</Notice>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={chosen.size === 0 && !text.trim()}>
              Add tags
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

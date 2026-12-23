"use client";

import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { FolderPlus, Images } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { NewLinkDialog } from "./links-list";
import { Field, LoadError, Notice } from "./page-parts";
import { PhotoImage } from "./photo-image";
import { allPieces, fits, type PhotoAct } from "./photo-rules";
import { photosErrorMessage } from "./photos";
import { useWho } from "./photos-view";
import { plural } from "./storage";
import { photosKeys, usePhotosQuery } from "./storage-data";

export function useAlbums(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["library", "albums"], () => client.albums.list(orgId));
}

const MOST_IN_A_LINK = 500;

/** Adding photos to albums, and sharing them by link: the dialogs, and what opens them. */
export function useAlbumActs(orgId: string, slug: string): { act: (what: PhotoAct, photos: PhotoAsset[], done: () => void) => boolean; dialogs: React.ReactNode } {
  const who = useWho(orgId);
  const { toast } = useToast();
  const [open, setOpen] = React.useState<{ what: "album" | "share"; ids: string[]; done: () => void } | null>(null);
  return {
    act: (what, photos, done) => {
      if (what !== "album" && what !== "share") return false;
      const ids = photos.filter((a) => fits(what, a, who)).map((a) => a.id);
      if (what === "share" && ids.length > MOST_IN_A_LINK) toast({ kind: "warning", title: `A link holds up to ${MOST_IN_A_LINK} photos`, description: "Put these in an album and share that." });
      else if (ids.length) setOpen({ what, ids, done });
      return true;
    },
    dialogs: open && (open.what === "album" ? <AddToAlbumDialog orgId={orgId} slug={slug} ids={open.ids} onClose={() => setOpen(null)} onDone={open.done} /> : <NewLinkDialog orgId={orgId} to={{ assetIds: open.ids }} what={plural(open.ids.length, "photo")} onClose={() => setOpen(null)} />),
  };
}

function AddToAlbumDialog({ orgId, slug, ids, onClose, onDone }: { orgId: string; slug: string; ids: string[]; onClose: () => void; onDone: () => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const albums = useAlbums(orgId);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const made = React.useRef<{ id: string; name: string } | null>(null);
  const into = albums.data?.filter((a) => a.role !== "viewer") ?? [];

  const add = async (album: { id: string; name: string } | null) => {
    setBusy(true);
    setProblem(null);
    const r = await wrap(async () => {
      // Made already, if adding to it is what failed the last time.
      const to = album ?? (made.current?.name === name.trim() ? made.current : (made.current = await client.albums.create(orgId, { name: name.trim() })));
      const all = await allPieces(ids, 500, (some) => client.albums.addAssets(orgId, to.id, some));
      return { to, added: all.flatMap((x) => x.added).length, refused: all.flatMap((x) => x.refused).length };
    });
    setBusy(false);
    void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library", "albums"] });
    if (!r.ok) return setProblem(photosErrorMessage(r.error.code, "Could not add them."));
    const { to, added, refused } = r.data;
    toast({ kind: "success", title: added ? `${plural(added, "photo")} added to ${to.name}` : `Already in ${to.name}`, ...(refused ? { description: `${plural(refused, "photo")} could not be added: they are not yours to share.` } : {}) });
    onDone();
    onClose();
  };

  return (
    <Dialog open onOpenChange={(on) => !on && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add to an album</DialogTitle>
          <DialogDescription>{plural(ids.length, "photo")}. People the album is shared with will see {ids.length === 1 ? "it" : "them"}.</DialogDescription>
        </DialogHeader>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void add(null);
          }}
        >
          <div className="flex-1">
            <Field id="new-album" label="New album">
              {(p) => <Input {...p} value={name} maxLength={500} autoComplete="off" onChange={(e) => setName(e.target.value)} />}
            </Field>
          </div>
          <Button type="submit" variant="outline" className="h-11 sm:h-9" loading={busy} disabled={!name.trim()}>
            {!busy && <FolderPlus aria-hidden />} Create
          </Button>
        </form>
        {problem && <Notice tone="error">{problem}</Notice>}
        {albums.error && !albums.data && <LoadError what="your albums" error={albums.error} onRetry={albums.reload} />}
        {albums.loading && <Skeleton role="status" aria-label="Loading" className="h-32 w-full" />}
        {into.length > 0 && (
          <ul aria-label="Your albums" className="max-h-72 space-y-1 overflow-y-auto p-0.5">
            {into.map((a) => (
              <li key={a.id}>
                <button type="button" disabled={busy} onClick={() => void add(a)} className="flex w-full items-center gap-3 rounded-md p-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
                  <AlbumCover orgId={orgId} assetId={a.coverAssetId} className="h-11 w-11 rounded" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{a.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {plural(a.assetCount, "photo")}
                      {a.shared && " · shared"}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Link className="text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground" href={`/orgs/${slug}/albums`}>
          See all albums
        </Link>
      </DialogContent>
    </Dialog>
  );
}

export function AlbumCover({ orgId, assetId, className }: { orgId: string; assetId: string | null; className: string }) {
  if (assetId) return <PhotoImage orgId={orgId} assetId={assetId} alt="" className={`shrink-0 ${className}`} />;
  return (
    <span className={`flex shrink-0 items-center justify-center bg-muted text-muted-foreground ${className}`}>
      <Images className="h-1/3 max-h-8 min-h-4 w-1/3" aria-hidden />
    </span>
  );
}

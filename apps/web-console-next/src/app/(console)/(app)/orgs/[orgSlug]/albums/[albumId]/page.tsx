"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Images, MoreVertical, Share2 } from "lucide-react";
import type { PhotoAlbum, PhotoAsset } from "@saas/contracts/photos";
import { useAlbumActs } from "@/components/photos/album-acts";
import { AlbumForm } from "@/components/photos/album-form";
import { AlbumShareDialog } from "@/components/photos/album-share-dialog";
import { AlbumTalk } from "@/components/photos/album-talk";
import { LoadError, PageHeader } from "@/components/photos/page-parts";
import { usePeople } from "@/components/photos/people";
import { allPieces, inPieces, type PhotoAct } from "@/components/photos/photo-rules";
import { ListSource } from "@/components/photos/photo-source";
import { photosErrorMessage } from "@/components/photos/photos";
import { PhotosPage } from "@/components/photos/photos-page";
import { GridSkeleton, PhotosView } from "@/components/photos/photos-view";
import { saveBlob } from "@/components/photos/save-file";
import { useSource } from "@/components/photos/photo-grid";
import { useFreshPhotos } from "@/components/photos/use-fresh-photos";
import { spanOf } from "@/components/photos/sharing";
import { plural } from "@/components/photos/storage";
import { photosKeys, usePhotosQuery, useTenant } from "@/components/photos/storage-data";
import { useUpload } from "@/components/photos/uploads";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAsked } from "@/lib/use-asked";

export default function Page() {
  const albumId = useParams<{ albumId: string }>()?.albumId ?? "";
  return <PhotosPage>{(org, slug) => <Album orgId={org.id} slug={slug} albumId={albumId} />}</PhotosPage>;
}

function Album({ orgId, slug, albumId }: { orgId: string; slug: string; albumId: string }) {
  const { client } = useSession();
  const album = usePhotosQuery(orgId, ["library", "albums", albumId], () => client.albums.get(orgId, albumId), { poll: () => 30_000 });
  if (album.error && !album.data) return <LoadError what="this album" error={album.error} onRetry={album.reload} />;
  if (!album.data) return <GridSkeleton />;
  // No longer shared with this person, or deleted: what was read before is not theirs to see now.
  if (album.error && (album.error.code === "not_found" || album.error.code === "forbidden")) return <LoadError what="this album" error={album.error} onRetry={album.reload} />;
  return (
    <>
      {album.error && <LoadError stale what="this album" error={album.error} onRetry={album.reload} />}
      <Shown orgId={orgId} slug={slug} album={album.data} />
    </>
  );
}

function Shown({ orgId, slug, album }: { orgId: string; slug: string; album: PhotoAlbum }) {
  const { client } = useSession();
  const { toast } = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const people = usePeople(orgId);
  const asked = useAsked("share");
  const [open, setOpen] = React.useState<"share" | "settings" | "delete" | "leave" | null>(asked && album.role === "owner" ? "share" : null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const { id, order, role } = album;
  const source = React.useMemo(() => new ListSource({ page: (cursor) => client.albums.assets(orgId, id, cursor), keep: (a) => !a.trashedAt && a.visibility !== "locked" }), [client, orgId, id, order]);
  // Somebody else added or took out a photo.
  const count = React.useRef(album.assetCount);
  React.useEffect(() => {
    if (count.current !== album.assetCount) void source.reload();
    count.current = album.assetCount;
  }, [album.assetCount, source]);

  useSource(source);
  const shown = Math.min(source.sections()[0]?.count ?? 0, 200);
  const waiting = Array.from({ length: shown }, (_, index) => source.at({ section: 0, index })).some((a) => a?.thumbnail === "pending");
  useFreshPhotos(orgId, source, () => false, waiting, id);

  const own = useTenant(orgId).data?.libraries.filter((l) => l.role === "owner").sort((a, b) => Number(a.encryption !== null) - Number(b.encryption !== null)) ?? [];
  const upload = useUpload({ orgId, to: own, albumId: id, onArrive: () => void source.reload() });
  const albums = useAlbumActs(orgId, slug);
  const again = () => void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library", "albums"] });
  const attempt = async (work: () => Promise<unknown>, done: string | null) => {
    const r = await wrap(work);
    if (!r.ok) toast({ kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
    else if (done) toast({ kind: "success", title: done });
    again();
    return r.ok;
  };
  const act = (what: PhotoAct, photos: PhotoAsset[], done: () => void) => {
    if (what === "cover") {
      void attempt(() => client.albums.update(orgId, id, { coverAssetId: photos[0]!.id }), "This is the cover now");
      return true;
    }
    if (what === "leaveAlbum") {
      const ids = photos.map((p) => p.id);
      void attempt(async () => {
        const { done: parts, error } = await inPieces(ids, 500, (some) => client.albums.removeAssets(orgId, id, some));
        const removed = parts.flatMap((r) => r.removed);
        count.current -= removed.length;
        source.remove(removed);
        done();
        toast({
          kind: error ? "warning" : "success",
          title: `${plural(removed.length, "photo")} taken out of the album${error ? ", then it stopped" : ""}`,
          action: {
            label: "Undo",
            onClick: () =>
              void attempt(async () => {
                await allPieces(removed, 500, (some) => client.albums.addAssets(orgId, id, some));
                await source.reload();
              }, null),
          },
        });
      }, null);
      return true;
    }
    return albums.act(what, photos, done);
  };
  const download = async () => {
    setBusy("Preparing");
    await attempt(async () => {
      const { archives } = await client.photoLibrary.planDownload(orgId, { albumId: id });
      for (const [i, a] of archives.entries()) {
        setBusy(archives.length > 1 ? `Downloading ${i + 1} of ${archives.length}` : "Downloading");
        const name = archives.length > 1 ? `${album.name} ${i + 1}` : album.name;
        saveBlob(await (await client.photoLibrary.downloadArchive(orgId, a.assetIds, name)).blob(), `${name}.zip`);
      }
    }, null);
    setBusy(null);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={album.name}
        description={
          <>
            {album.description && <span className="mb-1 block whitespace-pre-line text-foreground">{album.description}</span>}
            {[role === "owner" ? null : `From ${people.name(album.ownerId)}`, spanOf(album), album.shared && album.members?.length ? `shared with ${album.members.map((m) => people.name(m.userId).replace(/^You$/, "you")).join(", ")}` : null].filter(Boolean).join(" · ")}
          </>
        }
      >
        {role === "owner" && (
          <Button variant="outline" onClick={() => setOpen("share")}>
            <Share2 aria-hidden /> Share
          </Button>
        )}
        {role !== "viewer" && upload.button}
        {album.assetCount > 0 && (
          <Button variant="outline" loading={busy !== null} onClick={() => void download()}>
            {busy === null && <Download aria-hidden />} {busy ?? "Download"}
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label="More for this album">
              <MoreVertical />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {role === "owner" ? (
              <>
                <DropdownMenuItem onSelect={() => setOpen("settings")}>Album settings</DropdownMenuItem>
                <DropdownMenuItem className="text-destructive-text" onSelect={() => setOpen("delete")}>
                  Delete album
                </DropdownMenuItem>
              </>
            ) : (
              <DropdownMenuItem onSelect={() => setOpen("leave")}>Leave album</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </PageHeader>

      <PhotosView
        orgId={orgId}
        slug={slug}
        source={source}
        view="album"
        label="Photos in this album"
        act={act}
        mayTakeOut={role !== "viewer"}
        mayCover={role === "owner"}
        side={(a) => <AlbumTalk key={a.id} orgId={orgId} album={album} assetId={a.id} people={people} className="mb-6 border-b pb-6" />}
        empty={<EmptyState icon={Images} title="Nothing in this album yet" description={role === "viewer" ? "Photos show up here when they are added." : "Upload some here, or choose photos in your timeline and add them."} {...(role === "viewer" ? {} : { primaryAction: { label: "Choose photos", href: `/orgs/${slug}/photos` } })} />}
      />
      {album.shared && <AlbumTalk orgId={orgId} album={album} people={people} className="max-w-xl border-t pt-6" />}

      {albums.dialogs}
      {open === "share" && <AlbumShareDialog orgId={orgId} slug={slug} album={album} onClose={() => setOpen(null)} onChange={again} />}
      {open === "settings" && <AlbumForm orgId={orgId} album={album} onClose={() => setOpen(null)} onSaved={again} />}
      <ConfirmDialog
        open={open === "delete"}
        onOpenChange={(on) => !on && setOpen(null)}
        title={`Delete ${album.name}?`}
        description="It is gone for everyone, with its comments and links. The photos stay."
        confirmLabel="Delete album"
        onConfirm={async () => {
          if (await attempt(() => client.albums.remove(orgId, id), "Album deleted")) router.push(`/orgs/${slug}/albums`);
        }}
      />
      <ConfirmDialog
        open={open === "leave"}
        onOpenChange={(on) => !on && setOpen(null)}
        title={`Leave ${album.name}?`}
        description="You no longer see it. Photos you added stay in it."
        confirmLabel="Leave album"
        onConfirm={async () => {
          if (people.me && (await attempt(() => client.albums.removeMember(orgId, id, people.me!.id), "You left the album"))) router.push(`/orgs/${slug}/albums`);
        }}
      />
    </div>
  );
}

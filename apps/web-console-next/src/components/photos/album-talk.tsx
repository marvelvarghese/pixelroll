"use client";

import * as React from "react";
import { Heart } from "lucide-react";
import type { PhotoActivity, PhotoAlbum } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { LoadError } from "./page-parts";
import type { People } from "./people";
import { photosErrorMessage } from "./photos";
import { plural } from "./storage";
import { usePhotosQuery } from "./storage-data";

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Likes and comments: on the album, or on one photo in it. */
export function AlbumTalk({ orgId, album, assetId, people, className }: { orgId: string; album: PhotoAlbum; assetId?: string; people: People; className?: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const all = usePhotosQuery(
    orgId,
    ["library", "talk", album.id, assetId ?? null],
    async () => {
      const out: PhotoActivity[] = [];
      for (let cursor: string | null | undefined, pages = 0; pages === 0 || (cursor && pages < 20); pages++) {
        const page = await client.albums.activities(orgId, album.id, { ...(assetId ? { assetId } : {}), ...(cursor ? { cursor } : {}) });
        out.push(...page.data);
        cursor = page.meta.cursor;
      }
      // Without a photo the API answers everything; here it is what is said of the album itself.
      return assetId ? out : out.filter((a) => a.assetId === null);
    },
    { poll: () => 20_000 },
  );
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [removing, setRemoving] = React.useState<PhotoActivity | null>(null);
  const id = React.useId();
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    const r = await wrap(work);
    setBusy(false);
    if (!r.ok) toast({ kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
    all.reload();
    return r.ok;
  };
  const likes = all.data?.filter((a) => a.kind === "like") ?? [];
  const comments = all.data?.filter((a) => a.kind === "comment") ?? [];
  const mine = likes.find((l) => l.userId === people.me?.id);
  if (!album.activity && comments.length + likes.length === 0) return null;
  return (
    <section aria-label={assetId ? "Comments on this photo" : "Comments on this album"} className={cn("space-y-3 text-sm", className)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Comments</h2>
        <Button variant="ghost" size="sm" className="h-9" aria-pressed={Boolean(mine)} disabled={busy || !all.data || (!album.activity && !mine)} onClick={() => void run(() => (mine ? client.albums.removeActivity(orgId, album.id, mine.id) : client.albums.like(orgId, album.id, assetId)))}>
          <Heart className={cn(mine && "fill-current text-primary")} aria-hidden />
          {likes.length === 0 ? "Like" : plural(likes.length, "like")}
          <span className="sr-only">{mine ? ". You like it" : ""}</span>
        </Button>
      </div>
      {likes.length > 0 && <p className="text-xs text-muted-foreground">Liked by {likes.map((l) => people.name(l.userId).replace(/^You$/, "you")).join(", ")}</p>}
      {all.error && !all.data && <LoadError what="the comments" error={all.error} onRetry={all.reload} />}
      {all.loading && <Skeleton role="status" aria-label="Loading" className="h-10" />}
      {comments.length > 0 && (
        <ul className="space-y-3">
          {comments.map((c) => (
            <li key={c.id}>
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{people.name(c.userId)}</span>
                <span className="text-xs text-muted-foreground">{when(c.createdAt)}</span>
                {(c.userId === people.me?.id || album.role === "owner") && (
                  <button type="button" className="ml-auto min-h-6 rounded px-1 text-xs text-muted-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setRemoving(c)}>
                    Delete<span className="sr-only"> the comment of {people.name(c.userId)}</span>
                  </button>
                )}
              </p>
              <p className="whitespace-pre-line [overflow-wrap:anywhere]">{c.text}</p>
            </li>
          ))}
        </ul>
      )}
      {album.activity ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void run(() => client.albums.comment(orgId, album.id, text.trim(), assetId)).then((ok) => ok && setText(""));
          }}
        >
          <label htmlFor={id} className="sr-only">
            Your comment
          </label>
          <Textarea id={id} rows={2} maxLength={2000} className="min-h-16" placeholder="Write a comment" value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" size="sm" variant="outline" disabled={busy || !text.trim()}>
            Post
          </Button>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">The album&apos;s owner turned comments off.</p>
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(on) => !on && setRemoving(null)}
        title="Delete this comment?"
        description="It is gone for everyone who sees the album."
        confirmLabel="Delete comment"
        onConfirm={async () => {
          await run(() => client.albums.removeActivity(orgId, album.id, removing!.id));
        }}
      />
    </section>
  );
}

"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Sparkles, Trash2 } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useSession } from "@/lib/session";
import { LoadError } from "./page-parts";
import { doneText, inPieces } from "./photo-rules";
import { photosErrorMessage } from "./photos";
import { PhotosHead } from "./photos-page";
import { plural } from "./storage";
import { photosKeys, usePhotosQuery } from "./storage-data";
import { ActBar, cleanupKey, Closer, SmallAct, Tick, TICKS } from "./tidy";

/**
 * What can go, in one list: the same file in two libraries, and old
 * screenshots. Only of the same file is anything ticked beforehand, and
 * nothing goes without a press. What is blurry or nearly the same is found by
 * the apps: they have the pictures, and no picture is looked into here.
 */
export function Cleanup({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const found = usePhotosQuery(orgId, cleanupKey, () => client.photoLibrary.cleanup(orgId));
  /** What somebody ticked or did not want ticked; of the rest the copies are. */
  const [chosen, setChosen] = React.useState<ReadonlyMap<string, boolean>>(new Map());
  const [closer, setCloser] = React.useState<PhotoAsset | null>(null);
  const [busy, setBusy] = React.useState(false);

  const copies = found.data?.copies ?? [];
  const shots = found.data?.screenshots ?? [];
  const others = copies.flatMap((g) => g.others.map((a) => a.id));
  const same = new Set(others);
  const picked = (id: string) => chosen.get(id) ?? same.has(id);
  const all = [...others, ...shots.map((a) => a.id)];
  const going = all.filter(picked);
  const turn = (ids: string[], on: boolean) => setChosen((was) => new Map([...was, ...ids.map((id) => [id, on] as const)]));
  const forget = (ids: string[]) => setChosen((was) => new Map([...was].filter(([id]) => !ids.includes(id))));
  const fresh = () => qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library"] });

  /** Does it in pieces, says what was done, and lets it be taken back. */
  const change = async (ids: string[], work: (some: string[]) => Promise<{ changed: string[] }>, back: (some: string[]) => Promise<unknown>, said: (n: number) => string) => {
    setBusy(true);
    const { done, error } = await inPieces(ids, 500, work);
    const changed = done.flatMap((r) => r.changed);
    forget(changed);
    await fresh();
    setBusy(false);
    const problem = error ? photosErrorMessage((error as { code?: string }).code, "Try again in a moment.") : null;
    if (changed.length === 0) return toast({ kind: "error", title: "That did not work", description: problem ?? "They are as they were." });
    const undo = async () => {
      const { error: stopped } = await inPieces(changed, 500, back);
      await fresh();
      if (stopped) toast({ kind: "error", title: "That did not work", description: photosErrorMessage((stopped as { code?: string }).code, "Try again in a moment.") });
    };
    toast({ kind: problem ? "warning" : "success", title: said(changed.length), ...(problem ? { description: `Then it stopped. ${problem}` } : {}), action: { label: "Undo", onClick: () => void undo() } });
  };
  const trash = () => change(going, (some) => client.photoLibrary.trash(orgId, some), (some) => client.photoLibrary.restore(orgId, some), (n) => doneText("trash", n, 0));
  /** `best` is kept along with the others: otherwise it would be the one too many from then on. */
  const keep = async (ids: string[], best?: string) => {
    const r = await client.photoLibrary.keep(orgId, best ? [best, ...ids] : ids);
    return { changed: r.changed.filter((id) => id !== best) };
  };
  const stay = (ids: string[], best?: string) => change(ids, (some) => keep(some, best), (some) => client.photoLibrary.keep(orgId, some, false), (n) => (n === 1 ? "It stays, and won’t come up again" : `${n.toLocaleString("en-US")} stay, and won’t come up again`));

  const head = (name: string, more: string, ids: string[]) => {
    const on = ids.every(picked);
    return (
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">
            {name} <span className="font-normal text-muted-foreground">{ids.length.toLocaleString("en-US")}</span>
          </h2>
          <p className="text-sm text-muted-foreground">{more}</p>
        </div>
        <SmallAct className="shrink-0" onClick={() => turn(ids, !on)} disabled={busy}>
          {on ? "Select none" : "Select all"}
        </SmallAct>
      </div>
    );
  };
  const tick = (a: PhotoAsset) => <Tick key={a.id} orgId={orgId} asset={a} picked={picked(a.id)} onTurn={() => turn([a.id], !picked(a.id))} onCloser={() => setCloser(a)} />;
  const rest = shots.map((a) => a.id).filter((id) => !picked(id));
  const count = found.data?.count ?? 0;
  return (
    <div className="space-y-8">
      <PhotosHead slug={slug} title="Cleanup" />
      {found.error && <LoadError what="what can go" error={found.error} onRetry={found.reload} stale={found.data !== null} />}
      {found.loading && (
        <ul role="status" aria-label="Looking through your photos" className={TICKS}>
          {Array.from({ length: 14 }, (_, i) => (
            <li key={i}>
              <Skeleton className="aspect-square w-full rounded-lg" />
            </li>
          ))}
        </ul>
      )}
      {found.data && count === 0 && <EmptyState icon={Sparkles} title="Nothing to clean up" description="The same photo in two libraries, and screenshots older than 30 days, come up here. The apps also find copies, near copies and blurry photos on your phone." />}
      {count > 0 && (
        <div>
          <p className="text-lg font-semibold" data-testid="cleanup-count">
            {count.toLocaleString("en-US")} to look through
          </p>
          <p className="text-sm text-muted-foreground">
            Only what you tick goes, into the trash for 30 days.{all.length < count && ` These are the first ${all.length.toLocaleString("en-US")}.`} The apps also find near copies and blurry photos on your phone.
          </p>
        </div>
      )}
      {copies.length > 0 && (
        <section aria-label="Exact copies" className="space-y-4">
          {head("Exact copies", "The same file in more than one library. One of each stays.", others)}
          {copies.map((g) => (
            <div key={g.best.id}>
              <ul className={TICKS}>
                <Tick orgId={orgId} asset={g.best} onCloser={() => setCloser(g.best)} />
                {g.others.map(tick)}
              </ul>
              <SmallAct className="mt-1" onClick={() => void stay(g.others.map((a) => a.id), g.best.id)} disabled={busy}>
                Keep all of these
              </SmallAct>
            </div>
          ))}
        </section>
      )}
      {shots.length > 0 && (
        <section aria-label="Screenshots" className="space-y-4">
          {head("Screenshots", "Older than 30 days.", shots.map((a) => a.id))}
          <ul className={TICKS}>{shots.map(tick)}</ul>
          {rest.length > 0 && (
            <SmallAct onClick={() => void stay(rest)} disabled={busy}>
              {rest.length === shots.length ? (rest.length === 1 ? "Keep it" : `Keep all ${rest.length.toLocaleString("en-US")}`) : rest.length === 1 ? "Keep the other one" : `Keep the other ${rest.length.toLocaleString("en-US")}`}
            </SmallAct>
          )}
        </section>
      )}
      {going.length > 0 && (
        <ActBar>
          <Button variant="destructive" size="lg" className="shadow-lg" loading={busy} onClick={() => void trash()}>
            {!busy && <Trash2 aria-hidden />} Move {plural(going.length, "photo")} to the trash
          </Button>
        </ActBar>
      )}
      {closer && <Closer orgId={orgId} asset={closer} onClose={() => setCloser(null)} />}
    </div>
  );
}

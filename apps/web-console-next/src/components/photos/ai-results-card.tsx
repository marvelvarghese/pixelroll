"use client";

import * as React from "react";
import { Search, Trash2 } from "lucide-react";
import type { AiModelResults, AiSearchHit } from "@saas/contracts/photos-ai";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { TASK_LABEL, aiErrorMessage, modelName } from "./ai";
import { PhotoThumb } from "./photo-thumb";

type Say = (v: { error?: string; notice?: string }) => void;

/** What models found in a library: a search over it, and each model's share, which can be deleted. */
export function AiResultsCard({ orgId, library, onSay }: { orgId: string; library: PhotosLibrary; onSay: Say }) {
  const { client } = useSession();
  const [models, setModels] = React.useState<AiModelResults[]>([]);
  const [removing, setRemoving] = React.useState<AiModelResults | null>(null);

  const load = React.useCallback(async () => {
    const r = await wrap(() => client.photosAi.results(orgId, library.id));
    if (r.ok) setModels(r.data);
  }, [client, orgId, library.id]);
  React.useEffect(() => {
    void load();
  }, [load]);

  const remove = async (m: AiModelResults) => {
    const r = await wrap(() => client.photosAi.deleteResults(orgId, library.id, { modelId: m.modelId, task: m.task }));
    onSay(r.ok ? { notice: `${r.data.deleted.toLocaleString("en-US")} results are deleted. Your photos are not touched.` } : { error: aiErrorMessage(r.error) });
    await load();
  };

  if (models.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{library.name}: what was found</CardTitle>
        <CardDescription>Search what photos say and show, or delete what one model found.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {models.some((m) => m.task !== "faces") && <TextSearch orgId={orgId} libraryId={library.id} onSay={onSay} />}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Task</TableHead>
              <TableHead>Model</TableHead>
              <TableHead>Photos</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {models.map((m) => (
              <TableRow key={`${m.task} ${m.modelId}`}>
                <TableCell>{TASK_LABEL[m.task]}</TableCell>
                <TableCell>{modelName(m.modelId)}</TableCell>
                <TableCell>{m.count.toLocaleString("en-US")}</TableCell>
                <TableCell>
                  <Button variant="ghost" size="icon" aria-label={`Delete ${TASK_LABEL[m.task].toLowerCase()} from ${modelName(m.modelId)}`} onClick={() => setRemoving(m)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Delete these results?"
        description="Only what this model found is deleted. Your photos and other models' results stay."
        resourceName={removing ? `${TASK_LABEL[removing.task]} · ${modelName(removing.modelId)}` : undefined}
        confirmLabel="Delete"
        onConfirm={() => (removing ? remove(removing) : undefined)}
      />
    </Card>
  );
}

function TextSearch({ orgId, libraryId, onSay }: { orgId: string; libraryId: string; onSay: Say }) {
  const { client } = useSession();
  const [q, setQ] = React.useState("");
  const [found, setFound] = React.useState<{ q: string; hits: AiSearchHit[]; more: boolean } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setBusy(true);
    const r = await wrap(() => client.photosAi.searchText(orgId, libraryId, { q: q.trim(), limit: 24 }));
    setBusy(false);
    if (!r.ok) return onSay({ error: aiErrorMessage(r.error) });
    setFound({ q: q.trim(), hits: r.data.data, more: Boolean(r.data.meta.cursor) });
  };

  return (
    <div className="space-y-3">
      <form role="search" className="flex max-w-xl gap-2" onSubmit={(e) => void search(e)}>
        <Input aria-label="Search text and captions" placeholder="A word on a sign, a receipt, a beach" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" variant="outline" disabled={busy || !q.trim()}>
          <Search className="mr-2 h-4 w-4" />
          Search
        </Button>
      </form>
      {found && (
        <div aria-live="polite" className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {found.hits.length === 0 ? `Nothing says “${found.q}”.` : `${found.more ? "The newest " : ""}${found.hits.length} ${found.hits.length === 1 ? "photo" : "photos"} for “${found.q}”`}
          </p>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {found.hits.map((h) => (
              <li key={h.assetId} className="space-y-1">
                <PhotoThumb orgId={orgId} assetId={h.assetId} alt={h.snippet} />
                <p className="line-clamp-2 text-xs text-muted-foreground">{h.snippet}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

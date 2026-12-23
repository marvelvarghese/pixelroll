"use client";

import * as React from "react";
import { Eye, EyeOff, Merge } from "lucide-react";
import type { PeopleList, Person } from "@saas/contracts/photos-ai";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { aiErrorMessage, mergeText, personLabel } from "./ai";
import { BlobImage } from "./photo-thumb";

const PAGE = 60;

/** The people found in a library: name them, hide them, or say two are the same person. */
export function AiPeopleCard({ orgId, library, onSay }: { orgId: string; library: PhotosLibrary; onSay: (v: { error?: string; notice?: string }) => void }) {
  const { client } = useSession();
  const [list, setList] = React.useState<PeopleList | null>(null);
  const [shown, setShown] = React.useState(PAGE);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [withHidden, setWithHidden] = React.useState(false);
  const [merging, setMerging] = React.useState(false);

  const load = React.useCallback(async () => {
    const r = await wrap(() => client.photosAi.people(orgId, library.id, { limit: shown, hidden: withHidden }));
    if (r.ok) setList(r.data);
  }, [client, orgId, library.id, shown, withHidden]);
  React.useEffect(() => {
    void load();
  }, [load]);
  const grouping = (list?.facesWaiting ?? 0) > 0;
  React.useEffect(() => {
    if (!grouping) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [grouping, load]);

  const act = async (fn: () => Promise<unknown>, notice?: string) => {
    const r = await wrap(fn);
    onSay(r.ok ? (notice ? { notice } : {}) : { error: aiErrorMessage(r.error) });
    await load();
  };

  if (!list || (list.total === 0 && list.facesWaiting === 0)) return null;
  const chosen = picked.flatMap((id) => list.people.find((p) => p.id === id) ?? []);
  const visible = withHidden ? list.total : list.total - list.hidden;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{library.name}: people</CardTitle>
        <CardDescription>
          {list.facesWaiting > 0
            ? `${list.facesWaiting.toLocaleString("en-US")} faces are still being grouped.`
            : "Someone appears here once they are in three photos. Tick two or more who are the same person to merge them."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
          {list.people.map((p) => (
            <PersonTile
              key={p.id}
              orgId={orgId}
              person={p}
              picked={picked.includes(p.id)}
              onPick={(on) => setPicked(on ? [...picked, p.id] : picked.filter((x) => x !== p.id))}
              onName={(name) => act(() => client.photosAi.updatePerson(orgId, p.id, { name }))}
              onHide={() => act(() => client.photosAi.updatePerson(orgId, p.id, { hidden: !p.hidden }), p.hidden ? `${personLabel(p)} is shown again.` : `${personLabel(p)} is hidden, here and in the Immich app.`)}
            />
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          {chosen.length > 1 && (
            <Button variant="outline" onClick={() => setMerging(true)}>
              <Merge className="mr-2 h-4 w-4" />
              Merge {chosen.length}
            </Button>
          )}
          {visible > list.people.length && list.people.length === shown && shown < 1000 && (
            <Button variant="outline" onClick={() => setShown(Math.min(shown + PAGE, 1000))}>
              Show more
            </Button>
          )}
          {list.hidden > 0 && (
            <Button variant="ghost" onClick={() => setWithHidden(!withHidden)}>
              {withHidden ? "Leave out hidden people" : `Show ${list.hidden} hidden`}
            </Button>
          )}
        </div>
      </CardContent>
      <ConfirmDialog
        open={merging}
        onOpenChange={setMerging}
        title="Are these the same person?"
        description={mergeText(chosen)}
        confirmLabel="Merge"
        destructive={false}
        onConfirm={async () => {
          const [to, ...rest] = chosen;
          if (!to) return;
          await act(() => client.photosAi.mergePeople(orgId, to.id, rest.map((p) => p.id)), "They are one person now.");
          setPicked([]);
        }}
      />
    </Card>
  );
}

function PersonTile({ orgId, person, picked, onPick, onName, onHide }: { orgId: string; person: Person; picked: boolean; onPick: (on: boolean) => void; onName: (name: string) => Promise<void>; onHide: () => Promise<void> }) {
  const { client } = useSession();
  const [name, setName] = React.useState(person.name);
  React.useEffect(() => setName(person.name), [person.name]);
  // A new cover is a new picture.
  const load = React.useCallback(() => client.photosAi.personPicture(orgId, person.id), [client, orgId, person.id, person.coverFaceId]);
  const save = () => {
    if (name.trim() !== person.name) void onName(name.trim());
  };
  return (
    <li className="space-y-2">
      <BlobImage load={load} alt={personLabel(person)} />
      <Input
        aria-label={`Name of ${personLabel(person)}`}
        placeholder="Add a name"
        value={name}
        maxLength={200}
        onChange={(e) => setName(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <label className="flex items-center gap-2">
          <Checkbox checked={picked} onCheckedChange={onPick} aria-label={`Pick ${personLabel(person)}`} />
          {person.photos.toLocaleString("en-US")} {person.photos === 1 ? "photo" : "photos"}
        </label>
        <Button variant="ghost" size="icon" aria-label={`${person.hidden ? "Show" : "Hide"} ${personLabel(person)}`} onClick={() => void onHide()}>
          {person.hidden ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
        </Button>
      </div>
    </li>
  );
}

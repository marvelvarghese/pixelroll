"use client";

import * as React from "react";
import Link from "next/link";
import type { PhotosLibrary, StorageConnection } from "@saas/contracts/photos";
import type { ImmichCheck, ImportKind, NewPhotoImport, PhotoImport } from "@saas/contracts/photos-imports";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSession } from "@/lib/session";
import { FolderPicker } from "./folder-picker";
import { IMPORT_KINDS } from "./imports";
import { ChoiceCards, Field, Notice } from "./page-parts";
import { plural } from "./storage";
import { useStorageAction } from "./storage-data";

/** From where, into which library, and what that source asks for. */
export function ImportForm({ orgId, slug, manage, libraries, connections, onStarted }: { orgId: string; slug: string; manage: boolean; libraries: PhotosLibrary[]; connections: StorageConnection[]; onStarted: (i: PhotoImport) => void }) {
  const { client } = useSession();
  const { busy, problem, setProblem, run } = useStorageAction(orgId);
  const [kind, setKind] = React.useState<ImportKind>("takeout");
  const [library, setLibrary] = React.useState(libraries[0]!.id);
  const readable = connections.filter((c) => c.state === "active");
  const [connection, setConnection] = React.useState(readable[0]?.id ?? "");
  const [folder, setFolder] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [apiKey, setApiKey] = React.useState("");
  const [shared, setShared] = React.useState(false);
  const [check, setCheck] = React.useState<ImmichCheck | null>(null);
  const onStorage = kind === "folder" || kind === "takeout";

  const start = async (source: NewPhotoImport) => {
    const r = await run(() => client.photoImports.start(orgId, library, source));
    if (r.ok) onStarted(r.data);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (onStorage) return start({ kind, connectionId: connection, folder: folder.replace(/\/$/, "") });
    if (kind === "immich") {
      if (check) return start({ kind, url, apiKey, sharedAlbums: shared });
      const r = await run(() => client.photoImports.check(orgId, library, { kind, url, apiKey }));
      return r.ok ? setCheck(r.data) : undefined;
    }
    const r = await run(() => client.photoImports.connectGoogle(orgId, `/orgs/${slug}/import?library=${library}`));
    if (r.ok) window.location.assign(r.data.url);
  };
  /** What was checked was another server, or another key. */
  const change = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    setCheck(null);
  };

  const label = onStorage ? (kind === "folder" ? "Add these photos" : "Import these ZIP files") : kind === "picker" ? "Sign in to Google" : check ? "Start importing" : "Check the server";
  const blocked = onStorage && (!manage || !connection);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Bring photos in</CardTitle>
      </CardHeader>
      <CardContent>
        <form className="space-y-5" onSubmit={(e) => void submit(e)}>
          <ChoiceCards
            legend="Where are they now?"
            name="import-kind"
            value={kind}
            choices={IMPORT_KINDS}
            onChange={(k) => {
              setKind(k);
              setProblem(null);
            }}
          />
          {libraries.length > 1 && (
            <div className="max-w-sm space-y-1.5">
              <Label htmlFor="import-library">Into the library</Label>
              <Select value={library} onValueChange={setLibrary}>
                <SelectTrigger id="import-library">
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
            </div>
          )}

          {onStorage && !manage && <Notice tone="warning">Only owners and admins of this workspace can read folders on its storage. Ask one of them, or import from somewhere else.</Notice>}
          {onStorage && manage && readable.length === 0 && (
            <Notice tone="warning">
              There is no storage to read from yet. <Link href={`/orgs/${slug}/storage/new`} className="underline underline-offset-4">Add storage</Link> first.
            </Notice>
          )}
          {onStorage && manage && connection && (
            <div className="space-y-4">
              {kind === "takeout" && (
                <ol className="max-w-2xl list-decimal space-y-1 pl-5 text-sm">
                  <li>
                    At{" "}
                    <a href="https://takeout.google.com/settings/takeout/custom/photos" target="_blank" rel="noreferrer" className="underline underline-offset-4">
                      takeout.google.com
                    </a>{" "}
                    ask for Google Photos as .zip files. Google can put them on Drive, Dropbox, OneDrive or Box for you.
                  </li>
                  <li>Have all of them in one folder on storage you connected here.</li>
                  <li>Choose that folder. The ZIP files stay as they are; you can delete them once the import is done.</li>
                </ol>
              )}
              <div className="max-w-sm space-y-1.5">
                <Label htmlFor="import-connection">On</Label>
                <Select
                  value={connection}
                  onValueChange={(id) => {
                    setConnection(id);
                    setFolder("");
                  }}
                >
                  <SelectTrigger id="import-connection">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {readable.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <FolderPicker orgId={orgId} connectionId={connection} value={folder} onChange={setFolder} />
              {kind === "folder" && <Notice>Your files stay where they are and stay yours. If you delete one there yourself, PixelRoll loses that copy too.</Notice>}
            </div>
          )}

          {kind === "immich" && (
            <div className="max-w-xl space-y-4">
              <Field id="import-url" label="Server address" hint="It has to start with https:// and be reachable from the internet.">
                {(p) => <Input {...p} type="url" required inputMode="url" placeholder="https://photos.example.com" value={url} onChange={change(setUrl)} />}
              </Field>
              <Field id="import-key" label="API key" hint="In Immich under Account Settings, API Keys. It is kept encrypted while the import needs it, then erased.">
                {(p) => <Input {...p} type="password" required autoComplete="off" value={apiKey} onChange={change(setApiKey)} />}
              </Field>
              {check && (
                <Notice tone="success" title={`${check.user || "This account"} on Immich ${check.version}`} live>
                  <p>
                    {check.photos === null ? "" : `${plural(check.photos, "photo")}, ${plural(check.videos ?? 0, "video")} and `}
                    {plural(check.albums, "album")}. Photos in the locked folder and in the trash stay behind.
                  </p>
                  {check.missing.some((m) => m !== "asset.statistics") && <p>This key does not let PixelRoll read {check.missing.filter((m) => m !== "asset.statistics").map((m) => (m === "tag.read" ? "tags" : "people")).join(" or ")}, so those will not come along.</p>}
                </Notice>
              )}
              {check && (
                <label className="flex gap-3 text-sm">
                  <Checkbox checked={shared} onCheckedChange={(on) => setShared(on === true)} className="mt-0.5" />
                  <span>
                    <span className="block font-medium">Also albums others share with me</span>
                    <span className="block text-muted-foreground">With other people’s photos in them, as photos of yours.</span>
                  </span>
                </label>
              )}
            </div>
          )}

          {kind === "picker" && <p className="max-w-2xl text-sm text-muted-foreground">PixelRoll sees only what you choose. Google leaves out where photos were taken and albums, and converts videos. To bring everything as it was, use a Google Takeout.</p>}

          {problem && <Notice tone="error">{problem.text}</Notice>}
          <Button type="submit" disabled={busy || blocked}>
            {busy ? "One moment…" : label}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

"use client";

import * as React from "react";
import { Check, Download } from "lucide-react";
import type { DownloadPlan, PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { More, Notice } from "./page-parts";
import { allPieces } from "./photo-rules";
import { formatBytes, photosErrorMessage } from "./photos";
import { saveBlob } from "./save-file";
import { plural } from "./storage";

/** What one plan takes. */
const PLAN = 10_000;

/** Everything in somebody's own library, as files to keep: what they do before they leave. */
export function LibraryDownload({ orgId, library }: { orgId: string; library: PhotosLibrary }) {
  const { client } = useSession();
  const [archives, setArchives] = React.useState<DownloadPlan["archives"] | null>(null);
  const [found, setFound] = React.useState(0);
  const [busy, setBusy] = React.useState<"plan" | number | null>(null);
  const [kept, setKept] = React.useState<ReadonlySet<number>>(new Set());
  const [problem, setProblem] = React.useState<string | null>(null);
  const stop = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => stop.current?.abort(), []);

  const start = () => {
    stop.current?.abort();
    setProblem(null);
    return (stop.current = new AbortController()).signal;
  };
  const failed = (code: string) => setProblem(photosErrorMessage(code === "forbidden" ? "" : code, "That did not work. Try again in a moment."));

  const plan = async () => {
    const signal = start();
    setBusy("plan");
    setFound(0);
    const r = await wrap(async () => {
      const ids: string[] = [];
      for (const visibility of ["timeline", "archive", "locked"] as const) {
        for (let cursor: string | null | undefined; cursor !== null; ) {
          const page = await client.photoLibrary.search(orgId, { libraryId: library.id, visibility, limit: 500, ...(cursor ? { cursor } : {}) }, { signal });
          ids.push(...page.data.map((a) => a.id));
          setFound(ids.length);
          cursor = page.meta.cursor ?? null;
        }
      }
      return (await allPieces(ids, PLAN, (some) => client.photoLibrary.planDownload(orgId, { assetIds: some }, { signal }))).flatMap((p) => p.archives);
    });
    if (signal.aborted) return;
    setBusy(null);
    if (!r.ok) return failed(r.error.code);
    setKept(new Set());
    setArchives(r.data);
  };

  const get = async (which: number[]) => {
    const signal = start();
    for (const i of which) {
      setBusy(i);
      const name = archives!.length > 1 ? `${library.name} ${i + 1} of ${archives!.length}` : library.name;
      const r = await wrap(async () => (await client.photoLibrary.downloadArchive(orgId, archives![i]!.assetIds, name, signal)).blob());
      if (signal.aborted) return;
      if (!r.ok) {
        setBusy(null);
        return failed(r.error.code);
      }
      saveBlob(r.data, `${name}.zip`);
      setKept((was) => new Set(was).add(i));
    }
    setBusy(null);
  };

  const left = archives?.map((_, i) => i).filter((i) => !kept.has(i)) ?? [];
  return (
    <Card id="download" className="scroll-mt-20">
      <CardHeader>
        <CardTitle>Download everything</CardTitle>
        <CardDescription>The originals as ZIP files, archived and locked photos too. Not the trash.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {problem && <Notice tone="error">{problem}</Notice>}
        {library.encryption && (
          <>
            <p>The files are encrypted. You need your recovery key to open them.</p>
            <More>
              <p>They come encrypted. The script decrypt-photos.mjs, which is part of PixelRoll’s source, opens them with your recovery key. A photo you download from the timeline is opened for you.</p>
            </More>
          </>
        )}
        {archives === null ? (
          <Button variant="outline" loading={busy === "plan"} onClick={() => void plan()}>
            {busy !== "plan" && <Download aria-hidden />} {busy === "plan" ? `Looking through ${plural(found, "photo")}` : "Prepare the files"}
          </Button>
        ) : archives.length === 0 ? (
          <p className="text-muted-foreground">There are no photos in this library.</p>
        ) : (
          <>
            <ul aria-label="Files to download" className="max-h-80 divide-y overflow-y-auto" tabIndex={archives.length > 6 ? 0 : undefined}>
              {archives.map((a, i) => (
                <li key={i} className="flex items-center gap-3 py-2">
                  <span className="min-w-0 flex-1">
                    File {i + 1} of {archives.length}
                    <span className="block text-xs text-muted-foreground">
                      {plural(a.count, "photo")}, {formatBytes(a.sizeBytes)}
                    </span>
                  </span>
                  {kept.has(i) && (
                    <span className="flex items-center gap-1 text-xs text-success-text">
                      <Check className="h-4 w-4" aria-hidden /> Downloaded
                    </span>
                  )}
                  <Button variant="outline" size="sm" loading={busy === i} disabled={busy !== null} onClick={() => void get([i])}>
                    {kept.has(i) ? "Again" : "Download"}
                    <span className="sr-only"> file {i + 1}</span>
                  </Button>
                </li>
              ))}
            </ul>
            {archives.length > 1 && left.length > 0 && (
              <Button disabled={busy !== null} onClick={() => void get(left)}>
                <Download aria-hidden /> Download all, one after another
              </Button>
            )}
            {busy !== null && <p className="text-xs text-muted-foreground">Keep this page open until it is done.</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}

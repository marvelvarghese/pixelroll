"use client";

import * as React from "react";
import { Upload } from "lucide-react";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Notice } from "./page-parts";
import { UPLOAD_TYPES, photosErrorMessage } from "./photos";
import { plural } from "./storage";

interface Outcome {
  added: number;
  already: number;
  /** Uploaded again, but in the trash. */
  trashed: string[];
  failed: { name: string; why: string }[];
}

/** Uploads files one after another; `slot` is where what happens is shown. */
export function useUpload({ orgId, library, onChange }: { orgId: string; library: PhotosLibrary | undefined; onChange: () => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const input = React.useRef<HTMLInputElement>(null);
  const [at, setAt] = React.useState<{ n: number; of: number } | null>(null);
  const [out, setOut] = React.useState<Outcome | null>(null);

  const upload = async (files: File[]) => {
    if (!library || files.length === 0) return;
    const now: Outcome = { added: 0, already: 0, trashed: [], failed: [] };
    setOut(null);
    for (const [i, f] of files.entries()) {
      setAt({ n: i + 1, of: files.length });
      const r = await wrap(() => client.photos.upload(orgId, library.id, f, { filename: f.name, takenAt: new Date(f.lastModified).toISOString() }));
      if (!r.ok) {
        now.failed.push({ name: f.name, why: photosErrorMessage(r.error.code, "It could not be uploaded.") });
        if (r.error.code === "no_connections" || r.error.code === "unauthenticated") break;
      } else if (!r.data.duplicate) now.added++;
      else if (r.data.asset.trashedAt) now.trashed.push(r.data.asset.id);
      else now.already++;
    }
    setAt(null);
    setOut(now);
    if (input.current) input.current.value = "";
    onChange();
  };
  const restore = async (ids: string[]) => {
    const r = await wrap(() => client.photoLibrary.restore(orgId, ids));
    if (!r.ok) return toast({ kind: "error", title: "Could not restore them", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
    toast({ kind: "success", title: `${plural(r.data.changed.length, "photo")} restored` });
    setOut((o) => o && { ...o, trashed: [] });
    onChange();
  };

  const button = (
    <>
      <input ref={input} type="file" multiple accept={UPLOAD_TYPES} className="hidden" aria-hidden tabIndex={-1} data-testid="upload-input" onChange={(e) => void upload(Array.from(e.target.files ?? []))} />
      <Button disabled={!library} loading={at !== null} onClick={() => input.current?.click()}>
        {at === null && <Upload aria-hidden />}
        Upload
      </Button>
    </>
  );
  const slot = (
    <div className="space-y-2 empty:hidden">
      {at && (
        <Notice live>
          Uploading {at.n} of {at.of}
        </Notice>
      )}
      {out && (out.added > 0 || out.already > 0) && (
        <Notice tone="success">
          {[out.added ? `${plural(out.added, "photo")} uploaded` : null, out.already ? `${plural(out.already, "photo")} already in your library` : null].filter(Boolean).join(", ")}.
        </Notice>
      )}
      {out && out.trashed.length > 0 && (
        <Notice
          tone="warning"
          live
          title={`${plural(out.trashed.length, "photo")} ${out.trashed.length === 1 ? "is" : "are"} in the trash`}
          action={
            <Button variant="outline" size="sm" onClick={() => void restore(out.trashed)}>
              Restore
            </Button>
          }
        >
          You uploaded {out.trashed.length === 1 ? "it" : "them"} before and then moved {out.trashed.length === 1 ? "it" : "them"} to the trash.
        </Notice>
      )}
      {out && out.failed.length > 0 && (
        <Notice tone="error" title={`${plural(out.failed.length, "file")} could not be uploaded`}>
          <ul className="space-y-1">
            {out.failed.slice(0, 20).map((f, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                {f.name}: {f.why}
              </li>
            ))}
            {out.failed.length > 20 && <li>And {out.failed.length - 20} more.</li>}
          </ul>
        </Notice>
      )}
    </div>
  );
  return { button, slot, open: () => input.current?.click() };
}

"use client";

import * as React from "react";
import { Loader2, Share } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { openMetadata } from "@saas/sdk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSession } from "@/lib/session";
import { LockedError, openFile, safeType } from "./encryption";
import { pictureOf } from "./photo-image";
import { canTake, fileOf, named, readyText, tooMuch, type Got } from "./send";
import { plural } from "./storage";
import { useVault } from "./vault";

/**
 * Reads the photos and hands them to the device's own drawer. A browser opens
 * that only right after a press: where reading takes longer than it allows,
 * the button here is that press.
 */
export function SendDialog({ orgId, photos, onClose, onSent, onLink, onDownload }: { orgId: string; photos: PhotoAsset[]; onClose: () => void; onSent: () => void; /** Null: these cannot be in a link. */ onLink: (() => void) | null; onDownload: () => void }) {
  const { client } = useSession();
  const vault = useVault();
  const much = tooMuch(photos);
  const [read, setRead] = React.useState(0);
  const [state, setState] = React.useState<{ got: Got[]; missing: number } | "reading" | "failed" | "locked">("reading");
  const [again, setAgain] = React.useState(0);
  const is = React.useRef({ onClose, onSent });
  is.current = { onClose, onSent };

  const send = React.useCallback(async (files: File[]) => {
    try {
      await navigator.share({ files });
      is.current.onSent();
    } catch (e) {
      const name = (e as { name?: string }).name;
      // Put away without choosing anybody: what was chosen stays chosen.
      if (name === "AbortError") is.current.onClose();
      // It needs a press of its own: the button is there.
      else if (name !== "NotAllowedError") setState("failed");
    }
  }, []);

  const [byId, ids] = [vault.byId, photos.map((a) => a.id).join()];
  React.useEffect(() => {
    if (much) return;
    const abort = new AbortController();
    setState("reading");
    setRead(0);
    void (async () => {
      const got: Got[] = [];
      let missing = 0;
      try {
        for (const a of photos) {
          const said = a.encrypted
            ? await (async () => {
                const key = byId(a.encrypted!.keyId);
                if (!key) throw new LockedError("locked");
                return a.encrypted!.metadata ? await openMetadata(key, a.encrypted!.fileId, a.encrypted!.metadata) : {};
              })()
            : {};
          const one = await fileOf(
            async (part) => {
              const file = await client.photos.file(orgId, a.id, a.edit && part === "original" ? "full" : part, { signal: abort.signal, version: pictureOf(a) });
              const type = safeType(part === "original" ? (said.mime ?? file.type) : file.type);
              return { blob: a.encrypted ? await openFile(file, part, byId, a.encrypted.fileId, type) : new Blob([file], { type }), name: said.name ?? (a.edit && part === "original" ? named(a.originalName ?? "photo.jpg", type) : a.originalName) ?? "photo.jpg" };
            },
            a.kind !== "video",
            canTake,
          );
          if (abort.signal.aborted) return;
          if (one) got.push(one);
          else missing++;
          setRead((n) => n + 1);
        }
      } catch (e) {
        if (!abort.signal.aborted) setState(e instanceof LockedError ? "locked" : "failed");
        return;
      }
      // Each can go by itself; together they may be too much.
      const all = canTake(got.map((g) => g.file)) ? got : [];
      setState({ got: all, missing: photos.length - all.length });
      if (all.length && !missing && (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive !== false) void send(all.map((g) => g.file));
    })();
    return () => abort.abort();
  }, [ids, again, client, orgId, byId, much, send]);

  const ready = typeof state === "object" ? state : null;
  const word = much ?? (state === "failed" ? "They could not be read. Try again." : state === "locked" ? "Unlock the library first." : ready ? (ready.got.length ? readyText(ready.got, ready.missing) : "This browser cannot hand these over.") : `Getting ${photos.length === 1 ? "it" : "them"} ready${photos.length > 1 ? `: ${read} of ${photos.length}` : ""}`);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share {plural(photos.length, "photo")}</DialogTitle>
          <DialogDescription role="status">{word ?? `${photos.length === 1 ? "It goes" : "They go"} as ${photos.length === 1 ? "it is" : "they are"}${photos.some((a) => a.edit) ? "" : ", with the date and place in the file"}.`}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-wrap gap-2">
          {onLink && (
            <Button variant="outline" onClick={onLink}>
              Make a PixelRoll link
            </Button>
          )}
          {(much || (ready && ready.missing > 0)) && (
            <Button variant="outline" onClick={onDownload}>
              Download
            </Button>
          )}
          {state === "failed" && !much ? (
            <Button onClick={() => setAgain(again + 1)}>Try again</Button>
          ) : (
            !much &&
            state !== "locked" &&
            !(ready && ready.got.length === 0) && (
              <Button disabled={!ready} onClick={() => ready && void send(ready.got.map((g) => g.file))}>
                {ready ? <Share aria-hidden /> : <Loader2 className="motion-safe:animate-spin" aria-hidden />}
                Share
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

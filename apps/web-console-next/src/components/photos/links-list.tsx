"use client";

import * as React from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import type { SharedLink } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dayOf } from "./describe";
import { LinkOptions, MadeLink } from "./link-form";
import { photosErrorMessage } from "./photos";
import { formOfLink, linkText, newLinkForm } from "./sharing";
import { photosKeys, usePhotosQuery } from "./storage-data";

export function useLinks(orgId: string, albumId?: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, ["library", "links", albumId ?? "all"], () => client.sharedLinks.list(orgId, albumId ? { albumId } : {}));
}

/** Makes a link to an album or to photos, and shows it once. */
export function NewLinkDialog({ orgId, to, what, onClose }: { orgId: string; to: { albumId: string } | { assetIds: string[] }; what: string; onClose: () => void }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const [key, setKey] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{key ? "Your link is ready" : `Share ${what} with a link`}</DialogTitle>
          <DialogDescription>{key ? "Anyone who has it can open it, without an account." : "Anyone who has the link can open it, without an account."}</DialogDescription>
        </DialogHeader>
        {key ? (
          <MadeLink linkKey={key} onClose={onClose} />
        ) : (
          <LinkOptions
            start={newLinkForm()}
            album={"albumId" in to}
            save="Make link"
            problem={problem}
            onCancel={onClose}
            onSave={async (input) => {
              setProblem(null);
              const r = await wrap(() => client.sharedLinks.create(orgId, { ...input, ...to }));
              if (!r.ok) return setProblem(r.error.code === "asset_not_found" ? "Some of these photos are not yours to share." : r.error.code === "quota_exceeded" ? "You have as many links as one person can. Delete some first." : photosErrorMessage(r.error.code, "Could not make the link."));
              setKey(r.data.key);
              void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library", "links"] });
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A person's links: what each opens, and changing, renewing or deleting it. */
export function LinksList({ orgId, slug, links, albumNames, onChange }: { orgId: string; slug: string; links: SharedLink[]; albumNames?: Map<string, string>; onChange: () => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const [open, setOpen] = React.useState<{ how: "edit" | "renew" | "delete"; link: SharedLink } | null>(null);
  const [key, setKey] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const close = () => {
    setOpen(null);
    setProblem(null);
  };
  const nameOf = (l: SharedLink) => (l.albumId ? (albumNames?.get(l.albumId) ?? "Album") : "Single photos");
  const fail = (code: string) => toast({ kind: "error", title: "That did not work", description: photosErrorMessage(code, "Try again in a moment.") });
  return (
    <>
      <ul className="divide-y rounded-md border text-sm">
        {links.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <Link2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-medium [overflow-wrap:anywhere]">
                {l.albumId && albumNames ? (
                  <Link className="underline-offset-2 hover:underline" href={`/orgs/${slug}/albums/${l.albumId}`}>
                    {nameOf(l)}
                  </Link>
                ) : (
                  (l.description ?? nameOf(l))
                )}
              </p>
              <p className={l.expired ? "text-destructive-text" : "text-muted-foreground"}>{linkText(l)}</p>
              <p className="text-xs text-muted-foreground">Made {dayOf(l.createdAt)}</p>
            </div>
            <div className="flex flex-wrap gap-1">
              <Button variant="ghost" size="sm" onClick={() => setOpen({ how: "edit", link: l })}>
                Change<span className="sr-only"> the link to {nameOf(l)}</span>
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setOpen({ how: "renew", link: l })}>
                New link<span className="sr-only"> to {nameOf(l)} in its place</span>
              </Button>
              <Button variant="ghost" size="sm" className="text-destructive-text" onClick={() => setOpen({ how: "delete", link: l })}>
                Delete<span className="sr-only"> the link to {nameOf(l)}</span>
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {(open?.how === "edit" || key) && (
        <Dialog
          open
          onOpenChange={(on) => {
            if (on) return;
            close();
            setKey(null);
          }}
        >
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{key ? "Your new link is ready" : "Change this link"}</DialogTitle>
              <DialogDescription>{key ? "The old one no longer works." : "It keeps its address. Changes apply at once."}</DialogDescription>
            </DialogHeader>
            {key ? (
              <MadeLink linkKey={key} onClose={() => setKey(null)} />
            ) : (
              <LinkOptions
                start={formOfLink(open!.link)}
                album={open!.link.kind === "album"}
                hasPassword={open!.link.hasPassword}
                save="Save"
                problem={problem}
                onCancel={close}
                onSave={async (input) => {
                  const r = await wrap(() => client.sharedLinks.update(orgId, open!.link.id, input));
                  if (!r.ok) return setProblem(photosErrorMessage(r.error.code, "Could not save."));
                  toast({ kind: "success", title: "Saved" });
                  close();
                  onChange();
                }}
              />
            )}
          </DialogContent>
        </Dialog>
      )}
      <ConfirmDialog
        open={open?.how === "delete"}
        onOpenChange={(on) => !on && close()}
        title="Delete this link?"
        description="Whoever has it can no longer open it. The photos stay as they are."
        confirmLabel="Delete link"
        onConfirm={async () => {
          const r = await wrap(() => client.sharedLinks.remove(orgId, open!.link.id));
          if (r.ok) toast({ kind: "success", title: "Link deleted" });
          else fail(r.error.code);
          onChange();
        }}
      />
      <ConfirmDialog
        open={open?.how === "renew"}
        onOpenChange={(on) => !on && close()}
        title="Make a new link in its place?"
        description="The old address stops working at once. What it shows and allows stays the same."
        confirmLabel="Make new link"
        onConfirm={async () => {
          const r = await wrap(() => client.sharedLinks.renew(orgId, open!.link.id));
          if (r.ok) setKey(r.data.key);
          else fail(r.error.code);
          onChange();
        }}
      />
    </>
  );
}

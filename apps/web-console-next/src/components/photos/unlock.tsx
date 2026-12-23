"use client";

import * as React from "react";
import { Lock, ShieldAlert } from "lucide-react";
import { MIN_PASSPHRASE, openWithPassphrase, openWithRecoveryKey, PhotoEncryptionError, type LibraryKey } from "@saas/sdk";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { knownKey } from "./encryption";
import { Field, Notice } from "./page-parts";
import { photosErrorMessage } from "./photos";
import { useTenant } from "./storage-data";
import { useGate, useVault } from "./vault";

const PROBLEM: Record<PhotoEncryptionError["code"], string> = {
  wrong_key: "That does not open this library.",
  not_a_recovery_key: "That is not a recovery key. Compare it letter by letter with what you saved.",
  weak_passphrase: `Use at least ${MIN_PASSPHRASE} characters.`,
  damaged: "What PixelRoll’s server keeps of this library’s key is not right. Use the recovery key.",
};
export const encryptionProblem = (e: unknown): string | null => (e instanceof PhotoEncryptionError ? PROBLEM[e.code] : null);

/** Opens an encrypted library in this tab, with its passphrase or its recovery key. Neither is sent anywhere. */
export function UnlockDialog({ orgId, library, onClose, onOpen }: { orgId: string; library: PhotosLibrary; onClose: () => void; onOpen?: () => void }) {
  const { client } = useSession();
  const vault = useVault();
  const { toast } = useToast();
  const [how, setHow] = React.useState<"passphrase" | "recovery">("passphrase");
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [wrong, setWrong] = React.useState<string | null>(null);
  // With the recovery key it can be given a new passphrase, by its owner.
  const [opened, setOpened] = React.useState<LibraryKey | null>(null);

  // Last of all: what asked for the key goes from the page once the library is open, this dialog with it.
  const finish = (key: LibraryKey) => {
    vault.open(library.id, key);
    toast({ kind: "success", title: `${library.name} is open in this tab` });
    onOpen?.();
    onClose();
  };
  const open = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!text) return;
    setBusy(true);
    setWrong(null);
    const kept = await wrap(() => client.photos.libraryEncryption(orgId, library.id));
    if (!kept.ok) {
      setBusy(false);
      return setWrong(photosErrorMessage(kept.error.code, "The library could not be read. Try again in a moment."));
    }
    try {
      const known = knownKey(library.id);
      const key = how === "passphrase" ? await openWithPassphrase(kept.data, text, known ? { keyId: known } : {}) : await openWithRecoveryKey(text, kept.data);
      if (known && key.keyId !== known) throw new PhotoEncryptionError("wrong_key", "another key");
      setText("");
      if (how === "recovery" && library.role === "owner") setOpened(key);
      else finish(key);
    } catch (err) {
      setWrong(encryptionProblem(err) ?? "This browser could not open it.");
    }
    setBusy(false);
  };

  if (opened) return <PassphraseDialog orgId={orgId} library={library} libraryKey={opened} title="Choose a new passphrase?" description="You used the recovery key. If the passphrase is lost, give the library a new one now. The recovery key stays the same." onClose={() => finish(opened)} />;
  return (
    <Dialog open onOpenChange={(on) => !on && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Open {library.name}</DialogTitle>
          <DialogDescription>Its photos are encrypted. They are opened here in your browser, until you close this tab, lock the library or sign out.</DialogDescription>
        </DialogHeader>
        <form noValidate className="space-y-4" onSubmit={(e) => void open(e)}>
          {how === "passphrase" ? (
            <Field id="library-passphrase" label="Passphrase" error={wrong ?? undefined} hint="It is not sent to PixelRoll.">
              {(p) => <Input {...p} type="password" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />}
            </Field>
          ) : (
            <Field id="library-recovery" label="Recovery key" error={wrong ?? undefined} hint="With or without the dashes. It is not sent to PixelRoll.">
              {(p) => <Textarea {...p} rows={3} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="font-mono" value={text} onChange={(e) => setText(e.target.value)} />}
            </Field>
          )}
          <button
            type="button"
            className="text-sm underline underline-offset-4"
            onClick={() => {
              setHow(how === "passphrase" ? "recovery" : "passphrase");
              setText("");
              setWrong(null);
            }}
          >
            {how === "passphrase" ? "Use the recovery key" : "Use the passphrase"}
          </button>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!text}>
              Open
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Two fields that have to say the same, for a passphrase nobody can reset. */
export function usePassphrase() {
  const [one, setOne] = React.useState("");
  const [two, setTwo] = React.useState("");
  const [wrong, setWrong] = React.useState<{ one?: string; two?: string }>({});
  return {
    /** The passphrase, or null after saying what is wrong with it. */
    read: (): string | null => {
      const w = { ...([...one.normalize("NFKC")].length < MIN_PASSPHRASE ? { one: PROBLEM.weak_passphrase } : {}), ...(one !== two ? { two: "The two are not the same." } : {}) };
      setWrong(w);
      return Object.keys(w).length ? null : one;
    },
    clear: () => {
      setOne("");
      setTwo("");
    },
    fields: (
      <>
        <Field id="new-passphrase" label="Passphrase" error={wrong.one} hint={`At least ${MIN_PASSPHRASE} characters. Four or five words that have nothing to do with each other are good. Use it for this library only.`}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" value={one} onChange={(e) => setOne(e.target.value)} />}
        </Field>
        <Field id="new-passphrase-again" label="The same again" error={wrong.two}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" value={two} onChange={(e) => setTwo(e.target.value)} />}
        </Field>
      </>
    ),
  };
}

export function PassphraseDialog({ orgId, library, libraryKey, title = "Change the passphrase", description = "Everybody who uses this library needs the new one. The recovery key stays the same, and whoever kept the old passphrase and what came with it can still open the library.", onClose }: { orgId: string; library: PhotosLibrary; libraryKey: LibraryKey; title?: string; description?: string; onClose: () => void }) {
  const { client } = useSession();
  const { toast } = useToast();
  const passphrase = usePassphrase();
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(on) => !on && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const p = passphrase.read();
            if (!p) return;
            setBusy(true);
            setProblem(null);
            let wrapped;
            try {
              wrapped = await libraryKey.wrap(p);
            } catch (err) {
              setBusy(false);
              return setProblem(encryptionProblem(err) ?? "This browser could not make the new passphrase. The old one still works.");
            }
            const r = await wrap(() => client.photos.setLibraryEncryption(orgId, library.id, wrapped));
            setBusy(false);
            if (!r.ok) return setProblem(photosErrorMessage(r.error.code, "The passphrase was not changed. Try again in a moment."));
            passphrase.clear();
            toast({ kind: "success", title: "The new passphrase is set" });
            onClose();
          }}
        >
          {passphrase.fields}
          {problem && <Notice tone="error">{problem}</Notice>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Not now
            </Button>
            <Button type="submit" loading={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What stands between a person and an encrypted library's photos, and what to do about it. Nothing when it is open, or not encrypted. */
export function UnlockNotice({ orgId, libraryId }: { orgId: string; libraryId: string }) {
  const library = useTenant(orgId).data?.libraries.find((l) => l.id === libraryId);
  const gate = useGate(library);
  const vault = useVault();
  const [open, setOpen] = React.useState(false);
  const [plain, setPlain] = React.useState(false);
  if (!library || gate.at === "plain" || gate.at === "open") return null;
  if (gate.at === "locked") {
    return (
      <>
        <Notice
          action={
            <Button size="sm" onClick={() => setOpen(true)}>
              <Lock aria-hidden /> Open it
            </Button>
          }
        >
          {library.name} is encrypted. Its photos show once you open it with its passphrase.
        </Notice>
        {open && <UnlockDialog orgId={orgId} library={library} onClose={() => setOpen(false)} />}
      </>
    );
  }
  if (gate.at === "changed") {
    return (
      <Notice tone="error" title={`${library.name}: PixelRoll’s server gave out another key`}>
        This browser knows this library by a key that is not the one the server names now. Nothing is opened or added. Do not enter your passphrase. Ask whoever runs this PixelRoll what happened.
      </Notice>
    );
  }
  return (
    <>
      <Notice
        tone="error"
        title={`${library.name} was encrypted, and the server says it is not`}
        action={
          library.role === "owner" && (
            <Button variant="outline" size="sm" onClick={() => setPlain(true)}>
              <ShieldAlert aria-hidden /> Go on without encryption
            </Button>
          )
        }
      >
        That can happen when turning encryption on was cut off. It would look just the same if the server were not honest. Nothing is added to this library from this browser until its owner says that this is right.
      </Notice>
      <ConfirmDialog open={plain} onOpenChange={setPlain} title="Add photos without encryption?" description="From now on PixelRoll and the services your photos are stored on can see what you add to this library. To keep photos encrypted, make a new encrypted library instead." confirmLabel="Go on without" onConfirm={() => vault.acceptPlain(library.id)} />
    </>
  );
}

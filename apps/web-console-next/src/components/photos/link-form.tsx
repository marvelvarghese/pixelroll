"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyButton } from "@/components/ui/copy-button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { SharedLinkInput } from "@saas/sdk";
import { Field, Notice } from "./page-parts";
import { linkAddress, linkInput, type LinkForm } from "./sharing";

/** What a link shows and allows. For a new one, and for one that is there. */
export function LinkOptions({ start, album, hasPassword = false, save, onSave, onCancel, problem }: { start: LinkForm; album: boolean; hasPassword?: boolean; save: string; onSave: (input: SharedLinkInput) => Promise<void>; onCancel: () => void; problem: string | null }) {
  const id = React.useId();
  const [f, setF] = React.useState(start);
  const [wrong, setWrong] = React.useState<{ password?: string; date?: string }>({});
  const [busy, setBusy] = React.useState(false);
  const set = (change: Partial<LinkForm>) => setF((was) => ({ ...was, ...change }));
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const input = linkInput(f);
        if ("problems" in input) return setWrong(input.problems);
        setWrong({});
        setBusy(true);
        void onSave(input).finally(() => setBusy(false));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${id}-until`} label="Works until">
          {(p) => (
            <Select value={f.expires} onValueChange={(v) => set({ expires: v as LinkForm["expires"] })}>
              <SelectTrigger {...p} className="h-11 sm:h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {start.expires === "keep" && <SelectItem value="keep">As it is now</SelectItem>}
                <SelectItem value="1">Tomorrow</SelectItem>
                <SelectItem value="7">In 7 days</SelectItem>
                <SelectItem value="30">In 30 days</SelectItem>
                <SelectItem value="date">A day you choose</SelectItem>
                <SelectItem value="never">You delete it</SelectItem>
              </SelectContent>
            </Select>
          )}
        </Field>
        {f.expires === "date" && (
          <Field id={`${id}-date`} label="Last day" error={wrong.date}>
            {(p) => <Input {...p} type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} />}
          </Field>
        )}
        <Field id={`${id}-password`} label={hasPassword ? "New password" : "Password"} error={wrong.password} hint={hasPassword ? "Empty: the one it has stays." : "Optional. Send it apart from the link."}>
          {(p) => <Input {...p} type="text" value={f.password} disabled={f.dropPassword} autoComplete="off" onChange={(e) => set({ password: e.target.value })} />}
        </Field>
        <Field id={`${id}-note`} label="Note for visitors">
          {(p) => <Input {...p} value={f.description} maxLength={1000} onChange={(e) => set({ description: e.target.value })} />}
        </Field>
      </div>
      <fieldset className="space-y-3">
        <legend className="sr-only">What visitors can do</legend>
        {hasPassword && <Tick id={`${id}-drop`} label="Take away the password" checked={f.dropPassword} onChange={(v) => set({ dropPassword: v, password: "" })} />}
        <Tick id={`${id}-meta`} label="Show details" help="File names, and when, where and with which camera photos were taken." checked={f.showMetadata} onChange={(v) => set({ showMetadata: v, ...(v ? {} : { allowDownload: false }) })} />
        <Tick id={`${id}-down`} label="Allow downloads" help={f.showMetadata ? "The original files." : "Needs details to be shown, because an original file says all of that itself."} checked={f.allowDownload} disabled={!f.showMetadata} onChange={(v) => set({ allowDownload: v })} />
        {album && <Tick id={`${id}-up`} label="Let visitors add photos" help="They go into your library and this album, and use your storage." checked={f.allowUpload} onChange={(v) => set({ allowUpload: v })} />}
      </fieldset>
      {problem && <Notice tone="error">{problem}</Notice>}
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" loading={busy}>
          {save}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Tick({ id, label, help, checked, disabled = false, onChange }: { id: string; label: string; help?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex gap-3 text-sm">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} className="mt-0.5 h-5 w-5" {...(help ? { "aria-describedby": `${id}-help` } : {})} />
      <div>
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {help && (
          <p id={`${id}-help`} className="text-muted-foreground">
            {help}
          </p>
        )}
      </div>
    </div>
  );
}

/** A link just made. It is on the screen once: PixelRoll does not keep it. */
export function MadeLink({ linkKey, onClose }: { linkKey: string; onClose: () => void }) {
  const id = React.useId();
  const address = linkAddress(window.location.origin, linkKey);
  const box = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => box.current?.select(), []);
  return (
    <div className="space-y-4">
      <Field id={id} label="The link" hint="Copy it now. PixelRoll does not keep it, so it cannot be shown again; you can always make a new one.">
        {(p) => (
          <div className="flex gap-2">
            <Input {...p} ref={box} readOnly value={address} onFocus={(e) => e.target.select()} />
            <CopyButton value={address} label="Copy link" size="default" className="h-11 sm:h-9" />
          </div>
        )}
      </Field>
      <DialogFooter>
        <Button onClick={onClose}>Done</Button>
      </DialogFooter>
    </div>
  );
}

"use client";

import * as React from "react";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formProblems, libraryLabel, type PersonChoice, type ServerForm } from "./immich";

/** A server's name, libraries and people: the same to make one and to change one. */
export function ImmichServerForm({
  value,
  onChange,
  libraries,
  others = [],
  people,
  busy,
  unchanged = false,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  value: ServerForm;
  onChange: (f: ServerForm) => void;
  libraries: PhotosLibrary[];
  /** Libraries on the server that are other people's: this person can only take them off. */
  others?: string[];
  people: PersonChoice[];
  busy: boolean;
  unchanged?: boolean;
  submitLabel: string;
  onSubmit: () => void;
  onCancel?: () => void;
}) {
  const [tried, setTried] = React.useState(false);
  const id = React.useId();
  const problems = formProblems(value);
  const pick = (library: string, on: boolean) => onChange({ ...value, libraryIds: on ? [...value.libraryIds, library] : value.libraryIds.filter((l) => l !== library) });
  const choose = (user: string, role: "admin" | "user" | null) => {
    const rest = Object.entries(value.people).filter(([u]) => u !== user);
    onChange({ ...value, people: Object.fromEntries(role ? [...rest, [user, role]] : rest) });
  };
  const option = (key: string, checked: boolean, label: React.ReactNode, set: (on: boolean) => void, off = false) => (
    <li key={key} className="flex min-h-8 items-center gap-2">
      <Checkbox id={`${id}-${key}`} aria-labelledby={`${id}-${key}-l`} checked={checked} disabled={off} onCheckedChange={set} />
      <label id={`${id}-${key}-l`} htmlFor={`${id}-${key}`} className="min-w-0 flex-1 break-all text-sm">
        {label}
      </label>
      {checked && value.people[key] && (
        <Select value={value.people[key]} onValueChange={(v) => choose(key, v as "admin" | "user")}>
          <SelectTrigger className="h-8 w-28 shrink-0" aria-label="Role in the Immich app">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="user">User</SelectItem>
            <SelectItem value="admin">Admin</SelectItem>
          </SelectContent>
        </Select>
      )}
    </li>
  );

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (problems.length === 0) onSubmit();
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input id={`${id}-name`} autoComplete="off" maxLength={80} value={value.name} placeholder="Family photos" onChange={(e) => onChange({ ...value, name: e.target.value })} />
      </div>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Libraries it shows</legend>
        <p className="text-xs text-muted-foreground">Each person sees only the ones they are in. Someone who is in none of them gets their own, for themselves.</p>
        <ul>
          {libraries.map((l) => option(l.id, value.libraryIds.includes(l.id), libraryLabel(l), (on) => pick(l.id, on), Boolean(l.encryption) && !value.libraryIds.includes(l.id)))}
          {others.map((l) => option(l, value.libraryIds.includes(l), "Another person’s own library, which only they see here", (on) => pick(l, on)))}
        </ul>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Who can sign in</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {(["everyone", "members"] as const).map((a) => (
            <label key={a} className="flex min-h-8 items-center gap-2">
              <input type="radio" name={`${id}-access`} className="h-4 w-4 accent-primary" checked={value.access === a} onChange={() => onChange({ ...value, access: a })} />
              {a === "everyone" ? "Everyone in the workspace" : "Only people I choose"}
            </label>
          ))}
        </div>
        {value.access === "members" && <ul>{people.map((p) => option(p.userId, Boolean(value.people[p.userId]), `${p.label} · ${p.role}`, (on) => choose(p.userId, on ? "user" : null)))}</ul>}
      </fieldset>
      {tried && problems.length > 0 && (
        <p role="alert" className="text-sm text-destructive-text">
          {problems.join(" ")}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || unchanged}>
          {busy ? "Saving…" : submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

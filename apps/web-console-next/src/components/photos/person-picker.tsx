"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field, LoadError } from "./page-parts";
import type { People, Person } from "./people";

/** Choosing somebody of the workspace, and what they may do. Says so when there is nobody to choose. */
export function PersonPicker<R extends string>({ people, choices, busy, label, action, roles, onPick, alone }: { people: People; choices: Person[]; busy: boolean; label: string; action: string; roles?: { value: R; label: string; help: string }[]; onPick: (userId: string, role: R) => Promise<boolean>; /** What to do instead when nobody else is here. */ alone?: React.ReactNode }) {
  const id = React.useId();
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  const [who, setWho] = React.useState("");
  const [role, setRole] = React.useState<R | undefined>(roles?.[0]?.value);
  if (people.error) return <LoadError what="the people here" error={people.error} onRetry={people.reload} />;
  if (!people.others) return null;
  if (people.others.length === 0) return (
    <div className="rounded-md bg-muted/50 px-3 py-2 text-sm">
      Only you are in this workspace.{" "}
      <Link className="underline underline-offset-2 hover:no-underline" href={`/orgs/${slug}/people`}>
        Invite somebody
      </Link>
      . {alone ?? "To show photos to somebody who should not be here, make a shared link."}
    </div>
  );
  if (choices.length === 0) return <p className="text-sm text-muted-foreground">Everyone in this workspace is here already.</p>;
  return (
    <form
      className="space-y-3 border-t pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (who) void onPick(who, role as R).then((ok) => ok && setWho(""));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${id}-who`} label={label}>
          {(p) => (
            <Select value={who} onValueChange={setWho}>
              <SelectTrigger {...p}>
                <SelectValue placeholder="Choose a person" />
              </SelectTrigger>
              <SelectContent>
                {choices.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        {roles && (
          <Field id={`${id}-role`} label="They" hint={roles.find((r) => r.value === role)?.help}>
            {(p) => (
              <Select value={role as string} onValueChange={(v) => setRole(v as R)}>
                <SelectTrigger {...p}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {roles.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        )}
      </div>
      <Button type="submit" variant="outline" disabled={busy || !who}>
        {action}
      </Button>
    </form>
  );
}

"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiResult } from "@/lib/api";
import { immichErrorMessage } from "./immich";
import { Notice } from "./immich-notice";

export interface SecretLine {
  id: string;
  label: string;
  detail: string;
}

/** Things shown once and then known by name: app passwords, and API keys. */
export function ImmichSecretsCard(props: {
  title: string;
  description: string;
  placeholder: string;
  createLabel: string;
  empty: string;
  list: () => Promise<ApiResult<SecretLine[]>>;
  create: (name: string) => Promise<ApiResult<{ note: string; secret: string }>>;
  remove: (id: string) => Promise<ApiResult<unknown>>;
}) {
  const { list, create, remove } = props;
  const [lines, setLines] = React.useState<SecretLine[] | null>(null);
  const [fresh, setFresh] = React.useState<{ note: string; secret: string } | null>(null);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    const r = await list();
    if (r.ok) setLines(r.data);
    else setError(immichErrorMessage(r.error.code, r.error.message));
  }, [list]);
  React.useEffect(() => void load(), [load]);

  const act = async <T,>(work: Promise<ApiResult<T>>, then: (d: T) => void) => {
    setBusy(true);
    setError(null);
    const r = await work;
    setBusy(false);
    if (r.ok) then(r.data);
    else setError(immichErrorMessage(r.error.code, r.error.message));
    await load();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        <CardDescription>{props.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Notice error={error} />
        {fresh && (
          <div role="status" className="space-y-1 rounded-md border border-success/40 bg-success/10 p-3 text-sm">
            <p>{fresh.note} It is shown only once.</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 break-all rounded bg-muted px-2 py-1">{fresh.secret}</code>
              <CopyButton value={fresh.secret} />
            </div>
          </div>
        )}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(create(name.trim()), (d) => {
              setFresh(d);
              setName("");
            });
          }}
        >
          <Input aria-label="Name" className="w-48" maxLength={60} placeholder={props.placeholder} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="outline" disabled={busy}>
            {props.createLabel}
          </Button>
        </form>
        {lines === null ? (
          !error && <Skeleton className="h-6 w-40" />
        ) : lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{props.empty}</p>
        ) : (
          <ul className="divide-y text-sm">
            {lines.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-4 py-1.5">
                <span className="min-w-0 break-words">
                  {l.label} <span className="text-muted-foreground">· {l.detail}</span>
                </span>
                <Button variant="ghost" size="sm" disabled={busy} aria-label={`Delete ${l.label}`} onClick={() => void act(remove(l.id), () => setFresh(null))}>
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

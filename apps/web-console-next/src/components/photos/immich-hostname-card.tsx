"use client";

import * as React from "react";
import type { ImmichHostname } from "@saas/sdk";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";

/** The server at a domain of its owner's: add one, see what is still to do, take it off. */
export function ImmichHostnameCard({ hostname, busy, onAdd, onCheck, onRemove }: { hostname: ImmichHostname | null; busy: boolean; onAdd: (name: string) => void; onCheck: () => void; onRemove: () => void }) {
  const [name, setName] = React.useState("");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Your own domain {hostname && <Badge variant={hostname.state === "active" ? "success" : "secondary"}>{hostname.state === "active" ? "Working" : "Waiting"}</Badge>}
        </CardTitle>
        <CardDescription>{hostname ? hostname.hostname : "Use an address of yours, such as photos.your-domain.com. The address above keeps working."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!hostname && (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) onAdd(name.trim());
            }}
          >
            <Input aria-label="Domain" className="w-64" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="photos.your-domain.com" value={name} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" variant="outline" disabled={busy || !name.trim()}>
              Add domain
            </Button>
          </form>
        )}
        {hostname?.state === "pending" && (
          <>
            <p className="text-sm">Add {hostname.records.length === 1 ? "this record" : "these records"} where you manage the domain. It can take a few minutes to be seen.</p>
            <ul className="space-y-2 text-sm">
              {hostname.records.map((r) => (
                <li key={r.type} className="rounded-md border p-3">
                  <div className="font-medium">{r.type}</div>
                  {[r.name, r.value].map((v, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-muted-foreground">{i ? "Value" : "Name"}</span>
                      <code className="min-w-0 break-all">{v}</code>
                      <CopyButton value={v} />
                    </div>
                  ))}
                </li>
              ))}
            </ul>
            {hostname.problem && <p className="text-sm text-muted-foreground">Last check: {hostname.problem}</p>}
          </>
        )}
        {hostname && (
          <div className="flex gap-2">
            {hostname.state === "pending" && (
              <Button variant="outline" disabled={busy} onClick={onCheck}>
                Check now
              </Button>
            )}
            <Button variant="ghost" disabled={busy} onClick={onRemove}>
              Remove domain
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

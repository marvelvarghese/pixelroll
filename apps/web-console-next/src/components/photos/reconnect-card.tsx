"use client";

import * as React from "react";
import type { StorageConnection, StorageProviderManifest } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { readFolder } from "./agents";
import { FolderChoice } from "./folder-choice";
import { useAgents } from "./storage-data";

/** A new credential for a connection: a sign-in at the provider, or its keys typed again. */
export function ReconnectCard({
  connection,
  manifest,
  busy,
  onSignIn,
  onKeys,
  onFolder,
  orgId,
  slug,
}: {
  connection: StorageConnection;
  manifest: StorageProviderManifest;
  busy: boolean;
  onSignIn: () => void;
  /** Resolves true when it worked, and the form is emptied. */
  onKeys: (credentials: Record<string, string>) => Promise<boolean>;
  onFolder: (choice: { agentId: string; folder: string }) => Promise<boolean>;
  orgId: string;
  slug: string;
}) {
  // Asked for only when it is wanted, unless the connection cannot do without.
  const [open, setOpen] = React.useState(connection.breaker !== "closed" && (manifest.connect !== "agent" || connection.breakerReason === "auth"));
  const [values, setValues] = React.useState<Record<string, string>>({});

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await onKeys(Object.fromEntries(Object.entries(values).filter(([, v]) => v !== "")))) setValues({});
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Reconnect</CardTitle>
        <CardDescription>
          {manifest.connect === "oauth"
            ? `Sign in again${connection.account ? ` as ${connection.account}` : ""}, for instance after changing the password there. Your photos stay where they are.`
            : manifest.connect === "agent"
              ? "Reach the same files through another agent, for instance when the disk is in another computer now. Your photos stay where they are."
              : "Give it a new key or password. Leave a field empty to keep what it has. Your photos stay where they are."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {manifest.connect === "oauth" ? (
          <Button variant="outline" disabled={busy} onClick={onSignIn}>
            Sign in to {manifest.displayName}
          </Button>
        ) : manifest.connect === "agent" ? (
          open ? (
            <ToFolder orgId={orgId} slug={slug} busy={busy} onFolder={onFolder} />
          ) : (
            <Button variant="outline" onClick={() => setOpen(true)}>
              Choose another folder or computer
            </Button>
          )
        ) : !open ? (
          <Button variant="outline" onClick={() => setOpen(true)}>
            Enter a new key or password
          </Button>
        ) : (
          <form className="space-y-3" onSubmit={(e) => void submit(e)}>
            {manifest.fields.map((f) => (
              <div key={f.key} className="space-y-1">
                <Label htmlFor={`re-${f.key}`}>{f.label}</Label>
                <Input
                  id={`re-${f.key}`}
                  type={f.secret ? "password" : "text"}
                  autoComplete={f.secret ? "new-password" : "off"}
                  required={f.secret}
                  placeholder={f.secret ? "" : "Unchanged"}
                  value={values[f.key] ?? ""}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                />
              </div>
            ))}
            <Button type="submit" variant="outline" disabled={busy}>
              {busy ? "Checking…" : "Reconnect"}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function ToFolder({ orgId, slug, busy, onFolder }: { orgId: string; slug: string; busy: boolean; onFolder: (choice: { agentId: string; folder: string }) => Promise<boolean> }) {
  const agents = useAgents(orgId, 10_000);
  const [value, setValue] = React.useState("");
  const chosen = readFolder(value);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (chosen && (await onFolder(chosen))) setValue("");
  };
  return (
    <form className="space-y-4" onSubmit={(e) => void submit(e)}>
      <FolderChoice agents={agents} slug={slug} value={value} onChange={setValue} />
      {(agents.data?.some((a) => a.folders.length > 0) ?? false) && (
        <Button type="submit" variant="outline" disabled={busy || !chosen}>
          {busy ? "Checking…" : "Reconnect"}
        </Button>
      )}
    </form>
  );
}

"use client";

import * as React from "react";
import type { StorageConnection, StorageProviderManifest } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** A new credential for a connection: a sign-in at the provider, or its keys typed again. */
export function ReconnectCard({
  connection,
  manifest,
  busy,
  onSignIn,
  onKeys,
}: {
  connection: StorageConnection;
  manifest: StorageProviderManifest;
  busy: boolean;
  onSignIn: () => void;
  /** Resolves true when it worked, and the form is emptied. */
  onKeys: (credentials: Record<string, string>) => Promise<boolean>;
}) {
  // Asked for only when it is wanted, unless the connection cannot do without.
  const [open, setOpen] = React.useState(connection.breaker !== "closed");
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
            : "Give it a new key or password. Leave a field empty to keep what it has. Your photos stay where they are."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {manifest.connect === "oauth" ? (
          <Button variant="outline" disabled={busy} onClick={onSignIn}>
            Sign in to {manifest.displayName}
          </Button>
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

"use client";

import * as React from "react";
import type { StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Meter, Notice } from "./page-parts";
import { drainBlocker, drainOf, plural, waitingBy } from "./storage";

/** Emptying a connection, how far that is, and removing it after. */
export function ConnectionEmptyCard({ connection: c, all, busy, onDrain, onKeep, onRemove }: { connection: StorageConnectionDetail; all: StorageConnection[]; busy: boolean; onDrain: () => void; onKeep: () => void; onRemove: () => void }) {
  const draining = c.state === "draining" && c.drain;
  const at = c.drain ? drainOf(c.drain) : null;
  const blocker = c.state === "draining" || c.copies === 0 ? null : drainBlocker(c, all);
  const waiting = draining && !at!.done ? waitingBy(c.drain!.waiting).filter((w) => w.needsYou && w.reason !== "lost") : [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>{draining ? (at!.done ? "Ready to remove" : "Being emptied") : "Stop using it"}</CardTitle>
        <CardDescription>
          {draining
            ? at!.done
              ? at!.text
              : "Each photo gets a copy elsewhere, which is checked before the one here is deleted. You can leave this page."
            : c.copies === 0
              ? "No photo counts on it, so it can be removed."
              : `${plural(c.copies, "file")} of your photos, thumbnails among them, ${c.copies === 1 ? "has" : "have"} to move to your other storage first.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {draining && !at!.done && (
          <div className="space-y-2">
            <Meter share={at!.share} label="Emptied so far" tone="primary" />
            <p className="text-sm" role="status">
              {at!.text}
            </p>
          </div>
        )}
        {waiting.map((w) => (
          <Notice key={w.reason} tone="warning" title={`${plural(w.count, "photo")} cannot move yet: ${w.label.charAt(0).toLowerCase()}${w.label.slice(1)}`}>
            {w.help}
          </Notice>
        ))}
        {blocker && <Notice>{blocker}</Notice>}
        <div className="flex flex-wrap gap-2">
          {draining && (
            <Button variant="outline" disabled={busy} onClick={onKeep}>
              Keep using it
            </Button>
          )}
          {!draining && c.copies > 0 && (
            <Button variant="outline" disabled={busy || blocker !== null} onClick={onDrain}>
              Empty it
            </Button>
          )}
          {c.copies === 0 && (
            <Button variant="destructive" disabled={busy} onClick={onRemove}>
              Remove
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

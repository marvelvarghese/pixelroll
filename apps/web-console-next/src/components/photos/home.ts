// What the home page says first, and what it asks of a person (PXD-7). No
// React, so tests/web-console-next holds it to the order of the design (§5.3).

import type { PublicInvitation } from "@saas/contracts/membership";
import type { StorageConnection, StorageHealth } from "@saas/contracts/photos";
import { safetyOf } from "./storage";

/** What was read. `undefined`: not yet; `null`: it could not be read, which is not the same as none. */
export interface HomeFacts {
  health: Pick<StorageHealth, "replicas" | "lastScrub"> | null | undefined;
  connections: StorageConnection[] | null | undefined;
  /** How many photos this person has in their timeline. */
  photos: number | null | undefined;
}

export type LeadKind = "unknown" | "lost" | "last_copy" | "missing" | "no_storage" | "no_photos" | "one_copy" | "ok";
export interface Lead {
  kind: LeadKind;
  /** The number it leads with; null where there is none, or none that is known. */
  count: number | null;
}

const inUse = (c: StorageConnection): boolean => c.state !== "removed";

/** The one thing to say first; null while it is not known yet. The worst goes first, and not knowing before that. */
export function leadOf({ health, connections, photos }: HomeFacts): Lead | null {
  if (health === undefined) return null;
  if (!health?.replicas) return { kind: "unknown", count: null };
  const { lost, lastCopy, underReplicated } = health.replicas;
  if (lost > 0) return { kind: "lost", count: lost };
  if (lastCopy > 0) return { kind: "last_copy", count: lastCopy };
  if (underReplicated > 0) return { kind: "missing", count: underReplicated };
  if (connections === undefined || photos === undefined) return null;
  // Nothing is owed. Whether that is because all is well takes the connections to say.
  if (connections === null) return { kind: "unknown", count: null };
  if (!connections.some(inUse)) return { kind: "no_storage", count: null };
  if (photos === 0) return { kind: "no_photos", count: null };
  if (safetyOf(health, connections).tone !== "success") return { kind: "one_copy", count: null };
  return { kind: "ok", count: 0 };
}

export type Need =
  | { kind: "reconnect"; connection: StorageConnection }
  | { kind: "nearly_full"; connection: StorageConnection }
  | { kind: "invitation"; invitation: PublicInvitation };

const DAY = 86_400_000;

/** What waits for a person, most pressing first. What comes right by itself is not in it. */
export function needsOf(connections: StorageConnection[] | null | undefined, invitations: PublicInvitation[] | null | undefined, now = Date.now()): Need[] {
  const used = connections?.filter(inUse) ?? [];
  const reconnect = used.filter((c) => c.breaker !== "closed" && c.breakerReason === "auth");
  const full = used.filter((c) => c.nearlyFull && c.state === "active" && !reconnect.includes(c));
  const ending = (invitations ?? []).filter((i) => {
    const left = Date.parse(i.expiresAt) - now;
    return i.status === "pending" && left > 0 && left <= 2 * DAY;
  });
  return [
    ...reconnect.map((connection) => ({ kind: "reconnect" as const, connection })),
    ...full.map((connection) => ({ kind: "nearly_full" as const, connection })),
    ...ending.map((invitation) => ({ kind: "invitation" as const, invitation })),
  ];
}

export type StepId = "storage" | "photos" | "phone";
export interface Step {
  id: StepId;
  /** null: it could not be found out. */
  done: boolean | null;
  /** Something else has to come first. */
  waits: boolean;
}

/** The first steps, and which of them are done, from what the API knows. */
export function firstSteps(facts: { connections: StorageConnection[] | null | undefined; photos: number | null | undefined; servers: number | null | undefined }): Step[] {
  const storage = facts.connections ? facts.connections.some(inUse) : null;
  const photos = facts.photos == null ? null : facts.photos > 0;
  const phone = facts.servers == null ? null : facts.servers > 0;
  return [
    { id: "storage", done: storage, waits: false },
    { id: "photos", done: photos, waits: storage === false },
    { id: "phone", done: phone, waits: storage === false },
  ];
}

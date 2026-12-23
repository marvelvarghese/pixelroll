import { createSqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import { buildIdempotencyKey, enqueueNotification } from "@saas/notifications-client";
import type { TenantContext } from "@saas/photos-db";
import { orgUuid } from "./access.js";
import type { Env } from "./env.js";

// Telling people about storage (grand design §4): the audit trail, and an
// email to whoever connected it when only they can fix it. Both are best
// effort: neither may fail what they report on.

export type StorageEvent =
  | "storage.connection.created"
  | "storage.connection.updated"
  | "storage.connection.tripped"
  | "storage.connection.restored"
  | "storage.connection.reconnected"
  | "storage.connection.drained"
  | "storage.connection.removed"
  | "storage.transfer.requested"
  | "storage.pool.created"
  | "storage.pool.updated"
  | "storage.pool.removed"
  | "storage.pool.high_water"
  | "storage.policy.updated"
  | "storage.rebalance.requested"
  | "photos.replica.lost"
  | "photos.replica.repaired"
  | "storage.agent.paired"
  | "storage.agent.revoked";

/** What an event is about: a connection, unless it says otherwise. */
export interface Subject {
  id: string;
  label: string;
  kind?: string;
  provider?: string;
}

const id = (): string => crypto.randomUUID().replace(/-/g, "");

/** One audit entry. `payload` holds facts for people, never a credential or a provider's message. */
export async function audit(
  env: Env,
  ctx: TenantContext,
  type: StorageEvent,
  connection: Subject,
  description: string,
  opts: { actor?: { type: string; id: string }; requestId?: string; payload?: Record<string, unknown> } = {},
): Promise<void> {
  const org = orgUuid(ctx.orgId);
  if (!env.PLATFORM_DB || !org) return;
  try {
    const result = await createEventsRepository(createSqlExecutor(env.PLATFORM_DB)).appendEventWithAudit({
      event: {
        id: id(),
        type,
        version: 1,
        source: "storage-hub-worker",
        occurredAt: new Date(),
        actorType: opts.actor?.type ?? "system",
        actorId: opts.actor?.id ?? "storage-hub-worker",
        orgId: org,
        subjectKind: connection.kind ?? "storage_connection",
        subjectId: connection.id,
        requestId: opts.requestId ?? `hub_${id()}`,
        payload: { label: connection.label, ...(connection.provider ? { provider: connection.provider } : {}), ...opts.payload },
      },
      audit: { id: id(), category: "storage", description },
    });
    if (!result.ok) console.warn(JSON.stringify({ level: "warn", msg: "storage.audit_failed", type, connection: connection.id, error: result.error }));
  } catch (err) {
    console.warn(JSON.stringify({ level: "warn", msg: "storage.audit_failed", type, connection: connection.id, error: err instanceof Error ? err.name : "unknown" }));
  }
}

async function mail(env: Env, ctx: TenantContext, templateKey: string, to: { email: string }, templateData: Record<string, string | number>, once: string[]): Promise<boolean> {
  const org = orgUuid(ctx.orgId);
  if (!org) return false;
  const r = await enqueueNotification(
    env,
    { internalActor: "storage-hub-worker", actorSubjectType: "system", actorSubjectId: "storage-hub-worker", requestId: `hub_${id()}` },
    { orgId: org, category: "product", templateKey, templateData, recipient: { channel: "email", address: to.email.toLowerCase() }, idempotencyKey: buildIdempotencyKey(templateKey, ...once) },
  );
  return r.ok;
}

/** "Reconnect …": the provider refuses the credential, and only a person can give a new one. Once per outage, however many calls notice it. */
export function askToReconnect(env: Env, ctx: TenantContext, connection: { id: string; label: string }, to: { email: string; userId: string | null }, trippedAt: number): Promise<boolean> {
  return mail(env, ctx, "storage.connection.reconnect", to, { label: connection.label, trippedAt: new Date(trippedAt).toISOString() }, [connection.id, String(trippedAt)]);
}

/** Copies on a connection were found missing or damaged. Once for each scrub. */
export function sayDamaged(env: Env, ctx: TenantContext, connection: { id: string; label: string }, to: { email: string; userId: string | null }, found: { runId: string; copies: number; lost: number }): Promise<boolean> {
  return mail(env, ctx, "storage.copies.damaged", to, { label: connection.label, copies: found.copies, lost: found.lost }, [found.runId, connection.id]);
}

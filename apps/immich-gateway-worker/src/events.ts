import { createSqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import type { TenantContext } from "@saas/photos-db";
import { orgUuid } from "./access.js";
import type { Env } from "./env.js";

// The audit trail of virtual servers (immich-server design §4). Best effort:
// an entry that cannot be written never fails what it reports.

export type ServerEvent =
  | "immich.server.created"
  | "immich.server.updated"
  | "immich.server.paused"
  | "immich.server.resumed"
  | "immich.server.deleted"
  | "immich.session.created"
  | "immich.session.revoked"
  | "immich.api_key.created"
  | "immich.api_key.revoked";

const id = (): string => crypto.randomUUID().replace(/-/g, "");

/** `payload` holds ids and choices: never a token, a key or an address of a person. */
export async function audit(env: Env, ctx: TenantContext, type: ServerEvent, server: { id: string; name: string }, description: string, by: { actorId: string; requestId: string; payload?: Record<string, unknown> }): Promise<void> {
  const org = orgUuid(ctx.orgId);
  if (!env.PLATFORM_DB || !org) return;
  try {
    const result = await createEventsRepository(createSqlExecutor(env.PLATFORM_DB)).appendEventWithAudit({
      event: {
        id: id(), type, version: 1, source: "immich-gateway-worker", occurredAt: new Date(), actorType: "user", actorId: by.actorId, orgId: org,
        subjectKind: "immich_server", subjectId: server.id, requestId: by.requestId, payload: { name: server.name, ...by.payload },
      },
      audit: { id: id(), category: "immich", description },
    });
    if (!result.ok) console.warn(JSON.stringify({ level: "warn", msg: "immich.audit_failed", type, server: server.id }));
  } catch (err) {
    console.warn(JSON.stringify({ level: "warn", msg: "immich.audit_failed", type, server: server.id, error: err instanceof Error ? err.name : "unknown" }));
  }
}

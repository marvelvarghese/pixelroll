import { createSqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import type { TenantContext } from "@saas/photos-db";
import { orgUuid } from "./access.js";
import type { Env } from "./env.js";

// Events of the photos API (photos-api design §4). webhooks-worker sends them
// to whoever subscribed. Best effort: an event never fails what it reports.

export type PhotosEvent = "photos.asset.created" | "photos.asset.trashed" | "photos.asset.restored" | "photos.asset.deleted" | "photos.library.encryption_withdrawn" | "photos.album.shared" | "photos.import.completed" | "photos.link.created";

const id = (): string => crypto.randomUUID().replace(/-/g, "");

/** `payload` holds ids and counts: no names, places or keys. */
export async function emit(env: Env, ctx: TenantContext, type: PhotosEvent, subject: { kind: string; id: string }, payload: Record<string, unknown>, requestId: string): Promise<void> {
  const org = orgUuid(ctx.orgId);
  if (!env.PLATFORM_DB || !org) return;
  try {
    const result = await createEventsRepository(createSqlExecutor(env.PLATFORM_DB)).appendEvent({
      id: id(), type, version: 1, source: "photos-worker", occurredAt: new Date(), actorType: "user", actorId: ctx.actorId, orgId: org, subjectKind: subject.kind, subjectId: subject.id, requestId, payload,
    });
    if (!result.ok) console.warn(JSON.stringify({ level: "warn", msg: "photos.event_failed", type, requestId }));
  } catch (err) {
    console.warn(JSON.stringify({ level: "warn", msg: "photos.event_failed", type, requestId, error: err instanceof Error ? err.name : "unknown" }));
  }
}

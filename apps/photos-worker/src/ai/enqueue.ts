import type { AiTask } from "@saas/contracts/photos-ai";
import { AI_TASKS } from "@saas/contracts/photos-ai";
import { encryptedOf, aiJobs, aiRoute, contextForTenant, controlScope, indexScope, listTenantIds, parseAiConnection, parseAiOptin, type AiConnectionRow } from "@saas/photos-db";
import type { Env } from "../env.js";
import { aiRunner } from "./ai-runner.js";

// The one point where the asset pipeline meets AI (PXI-3): its last step calls
// `enqueueAi`. A library that has not opted in gets no row and no call.

/** Queues what a photo's library wants done to it. Returns the tasks queued. */
export async function enqueueAi(env: Env, tenantId: string, assetId: string): Promise<AiTask[]> {
  const ctx = await contextForTenant(env, tenantId, "workflow:asset-pipeline");
  if (!ctx) return [];
  const s = indexScope(env, ctx);
  const asset = await s.first<{ library_id: string; kind: string }>("photos_asset", { id: assetId }, { columns: ["library_id", "kind"] });
  if (!asset || asset.kind === "video") return [];
  // The picture of an edited photo is not looked at once more: its original was.
  if (await s.first("photos_picture_edit", { picture_id: assetId }, { columns: ["asset_id"] })) return [];
  if ((await encryptedOf(env, ctx, [asset.library_id])).size > 0) return [];
  const control = controlScope(env, ctx);
  const lib = await control.first<{ ai_optin: string }>("photos_library", { id: asset.library_id }, { columns: ["ai_optin"] });
  const optin = parseAiOptin(lib?.ai_optin);
  if (!optin.optedIn) return [];
  const rows = await control.select<AiConnectionRow>("photos_ai_connection", { state: { not: "removed" } });
  const connections = new Map(rows.map((r) => [r.id, parseAiConnection(r)]));
  // A paused model's photos wait for it.
  const tasks = AI_TASKS.filter((t) => aiRoute(optin, connections, t).length > 0);
  if (tasks.length === 0) return [];
  await aiJobs(env, ctx).add(asset.library_id, assetId, tasks, Date.now());
  await aiRunner(env, tenantId, { op: "wake" });
  return tasks;
}

/**
 * The cron: each tenant's runner drops what is left of photos that were
 * deleted, and wakes if a job waits (an alarm can be lost to a deploy). Each
 * does it for itself, so many tenants do not share one allowance of queries.
 */
export async function scheduledAi(env: Env): Promise<void> {
  if (!env.AI_RUNNER) return;
  for (const tenantId of await listTenantIds(env)) {
    await aiRunner(env, tenantId, { op: "tend" }).catch((err: unknown) => console.error(JSON.stringify({ at: "ai.cron", error: err instanceof Error ? err.name : "unknown" })));
  }
}

import type { ErasureStep } from "@saas/contracts/deletion";
import { createSqlExecutor } from "@saas/db/d1";
import { endingWorkspace } from "@saas/db/erasure";
import { contextForTenant, controlScope } from "@saas/photos-db";
import { agentLink } from "./agent-link.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { DEFAULT_POOL } from "./placement.js";
import { endSession } from "./uploads.js";

// What this Worker's Durable Objects keep of a workspace that ended with its
// account (PXN-2). From photos-worker, until it is `done`, while the rows that
// say which objects there are still stand:
//   POST /v1/internal/tenants/{ten}:ended
// Whether it ends, and what becomes of files, is read from the record of the
// deletion. Each object forgets everything, and its alarm:
//   UploadSession        a name, a path, and the last bytes of a file on its way
//   TransferQueue        the names of the sessions its large copies are in
//   AgentSession         whose agent it is; its channel is closed first
//   ConnectionGovernor   which connection, how fast it answers
//   FileIndexer          which connection, how far it had read
//   PoolLedger           bytes used on each connection
//   PlacementKeeper      what it was to look at next

export const TENANT_ENDED_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26}):ended$/;
const UPLOADS = 50;
const wipe = (ns: DurableObjectNamespace | undefined, name: string, query = "") => ns?.get(ns.idFromName(name)).fetch(`https://ended.internal/${query}`, { method: "DELETE" });

export async function handleTenantEnded(request: Request, env: Env, tenantId: string, requestId: string, now = new Date()): Promise<Response> {
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const ctx = await contextForTenant(env, tenantId, "deletion");
  if (!ctx) return successResponse({ done: true } satisfies ErasureStep, requestId);
  const org = ctx.orgId.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  const w = await endingWorkspace(createSqlExecutor(env.PLATFORM_DB), org, now);
  if (!w) return errorResponse("precondition_failed", "No deleted account says so", 409, requestId);
  const c = controlScope(env, ctx);
  const files = w.files === "delete";

  // Uploads first: calling one off goes by way of its connection.
  const uploads = await c.select<{ id: string }>("photos_upload", {}, { columns: ["id"], limit: UPLOADS });
  for (const u of uploads) {
    await endSession(env, `${tenantId}:${u.id}`, files);
    await c.delete("photos_upload", { id: u.id });
  }
  if (uploads.length === UPLOADS) return successResponse({ done: false, soon: true } satisfies ErasureStep, requestId);
  await wipe(env.TRANSFER_QUEUE, tenantId, `?files=${w.files}`);

  // The row first: an object that has forgotten its agent asks it who may come in.
  await c.update("home_agent", { state: "active" }, { state: "revoked", updated_at: now.getTime() });
  for (const a of await c.select<{ id: string }>("home_agent", {}, { columns: ["id"] })) if (env.AGENT_SESSION) await agentLink(env.AGENT_SESSION, a.id).end();
  for (const con of await c.select<{ id: string }>("storage_connection", {}, { columns: ["id"] })) {
    await wipe(env.FILE_INDEXER, `${tenantId}:${con.id}`);
    await wipe(env.CONNECTION_GOVERNOR, `${tenantId}:${con.id}`);
  }
  const pools = await c.select<{ id: string }>("storage_pool", {}, { columns: ["id"] });
  for (const p of new Set([DEFAULT_POOL, ...pools.map((x) => x.id)])) await wipe(env.POOL_LEDGER, `${tenantId}:${p}`);
  await wipe(env.PLACEMENT_KEEPER, tenantId);
  return successResponse({ done: true } satisfies ErasureStep, requestId);
}

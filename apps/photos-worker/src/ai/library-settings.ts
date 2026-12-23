import { AI_TASKS, isAiTask, type AiLibrarySettings, type AiTask, type AiTaskProgress } from "@saas/contracts/photos-ai";
import {
  encryptedOf, aiJobs, aiRoute, aiWorks, BUILT_TASKS, controlScope, featuresOf, parseAiConnection, parseAiOptin,
  type AiConnectionRow, type AiConnectionView, type AiOptin, type TenantContext,
} from "@saas/photos-db";
import { errorResponse, successResponse } from "../http.js";
import { refuseLibrary, type LibraryNeed } from "./library-access.js";
import { hurry, tenantOf } from "./connections.js";
import { modelId } from "./providers.js";
import { sendsTo } from "./at-home.js";
import type { AiRequest } from "./routes.js";

// A library's AI settings (ai-integrations design §2, PXI-2): the opt-in, and
// which connections do each task, in order. Opting in names where previews go:
// every connection in a route must be acknowledged, and the answer is kept with
// who gave it and when. Only the library's owner decides. Turning AI off drops
// what waits.

const MAX_ROUTE = 5;

interface Loaded {
  ctx: TenantContext;
  libraryId: string;
  optin: AiOptin;
  connections: Map<string, AiConnectionView>;
}

export async function loadLibrary(r: AiRequest, need: LibraryNeed): Promise<Loaded | Response> {
  const ctx = await tenantOf(r);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(r.env, ctx);
  const libraryId = r.params[0]!;
  const lib = await scope.first<{ ai_optin: string }>("photos_library", { id: libraryId }, { columns: ["ai_optin"] });
  if (!lib) return errorResponse("not_found", "No such library", 404, r.requestId);
  const refused = await refuseLibrary(r.env, ctx, libraryId, need, r.requestId);
  if (refused) return refused;
  const rows = await scope.select<AiConnectionRow>("photos_ai_connection", { state: { not: "removed" } });
  return { ctx, libraryId, optin: parseAiOptin(lib.ai_optin), connections: new Map(rows.map((x) => [x.id, parseAiConnection(x)])) };
}

/** The models a task's route would use now. */
function modelsFor(l: Loaded, task: AiTask): string[] {
  return aiWorks(l.optin, l.connections, task).map((c) => modelId(c.provider, c.tasks[task]!.model));
}

async function wire(r: AiRequest, l: Loaded): Promise<AiLibrarySettings> {
  const progress: Partial<Record<AiTask, AiTaskProgress>> = {};
  for (const c of await aiJobs(r.env, l.ctx).counts(l.libraryId)) {
    const p = (progress[c.task as AiTask] ??= { queued: 0, done: 0, failed: 0, skipped: 0 });
    p[c.state === "running" ? "queued" : (c.state as keyof AiTaskProgress)] += c.n;
  }
  const routes = Object.fromEntries(Object.entries(l.optin.routes).map(([t, ids]) => [t, (ids ?? []).filter((id) => l.connections.has(id))]));
  return { libraryId: l.libraryId, optedIn: l.optin.optedIn, routes, consents: l.optin.consents, features: featuresOf([l.optin], l.connections), progress };
}

export async function librarySettings(r: AiRequest): Promise<Response> {
  const l = await loadLibrary(r, r.request.method === "GET" ? "see" : "own");
  if (l instanceof Response) return l;
  if (r.request.method === "GET") return successResponse(await wire(r, l), r.requestId);

  const b = ((await r.request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (typeof b.optedIn !== "boolean") return errorResponse("validation_failed", "optedIn is true or false", 400, r.requestId);
  if (b.scope !== undefined && b.scope !== "new" && b.scope !== "all") return errorResponse("validation_failed", "scope is new or all", 400, r.requestId);
  if (b.optedIn && (await encryptedOf(r.env, l.ctx, [l.libraryId])).has(l.libraryId)) return errorResponse("encrypted", "This library is encrypted: no model can read its photos", 409, r.requestId);
  const routes: AiOptin["routes"] = {};
  for (const [t, ids] of Object.entries((b.routes ?? {}) as Record<string, unknown>)) {
    if (!isAiTask(t) || !BUILT_TASKS.includes(t)) return errorResponse("validation_failed", `routes: ${BUILT_TASKS.join(", ")}`, 400, r.requestId);
    if (!Array.isArray(ids) || ids.length > MAX_ROUTE || new Set(ids).size !== ids.length || !ids.every((id) => typeof id === "string" && l.connections.has(id))) {
      return errorResponse("validation_failed", `routes.${t}: up to ${MAX_ROUTE} of this workspace's AI connections, each once`, 400, r.requestId);
    }
    const unable = (ids as string[]).find((id) => !l.connections.get(id)!.tasks[t]?.ok);
    if (unable) return errorResponse("task_not_supported", `${l.connections.get(unable)!.label} did not pass its check for ${t}`, 409, r.requestId, { connectionId: unable, task: t });
    if (ids.length) routes[t] = ids as string[];
  }
  const used = [...new Set(Object.values(routes).flatMap((ids) => ids ?? []))];
  const acknowledged = Array.isArray(b.acknowledged) ? (b.acknowledged as unknown[]) : [];
  const unread = used.filter((id) => !acknowledged.includes(id));
  if (b.optedIn && unread.length) {
    return errorResponse("consent_required", "Previews of this library's photos would be sent to these services. Confirm each one.", 409, r.requestId, {
      connections: unread.map((id) => ({ id, label: l.connections.get(id)!.label, sendsTo: sendsTo(l.connections.get(id)!) })),
    });
  }
  const at = new Date().toISOString();
  // Consent is for a connection in use: one that leaves the routes has to be confirmed again to come back.
  const consents: AiOptin["consents"] = b.optedIn
    ? Object.fromEntries(used.map((id) => [id, l.optin.optedIn && l.optin.consents[id] ? l.optin.consents[id] : { sendsTo: new URL(l.connections.get(id)!.endpoint).host, by: r.actorId, at }]))
    : {};
  const next: Loaded = { ...l, optin: { optedIn: b.optedIn, routes, consents } };
  await controlScope(r.env, l.ctx).update("photos_library", { id: l.libraryId }, { ai_optin: JSON.stringify(next.optin) });

  const jobs = aiJobs(r.env, l.ctx);
  const off = AI_TASKS.filter((t) => aiRoute(next.optin, next.connections, t).length === 0);
  if (off.length) await jobs.cancel(l.libraryId, off);
  if (b.scope === "all") for (const t of AI_TASKS) if (modelsFor(next, t).length) await jobs.backfill(l.libraryId, t, "missing", modelsFor(next, t), Date.now());
  // What waited for one model may go to the one chosen now.
  if (off.length < AI_TASKS.length) await hurry(r.env, l.ctx);
  return successResponse(await wire(r, next), r.requestId);
}

/** POST …/ai:reindex {task?, scope?}: runs tasks over the photos already in the library. */
export async function reindex(r: AiRequest): Promise<Response> {
  const l = await loadLibrary(r, "own");
  if (l instanceof Response) return l;
  const b = ((await r.request.json().catch(() => null)) ?? {}) as { task?: unknown; scope?: unknown };
  if (b.task !== undefined && !isAiTask(b.task)) return errorResponse("validation_failed", `task is ${AI_TASKS.join(", ")}`, 400, r.requestId);
  if (b.scope !== undefined && b.scope !== "missing" && b.scope !== "all") return errorResponse("validation_failed", "scope is missing or all", 400, r.requestId);
  const tasks = AI_TASKS.filter((t) => (b.task === undefined || b.task === t) && modelsFor(l, t).length > 0);
  if (tasks.length === 0) return errorResponse("feature_off", "AI is off for this library, or no connected model does this", 409, r.requestId);
  const jobs = aiJobs(r.env, l.ctx);
  const queued: Partial<Record<AiTask, number>> = {};
  for (const t of tasks) queued[t] = await jobs.backfill(l.libraryId, t, b.scope ?? "missing", modelsFor(l, t), Date.now());
  await hurry(r.env, l.ctx);
  return successResponse({ queued }, r.requestId, 202);
}

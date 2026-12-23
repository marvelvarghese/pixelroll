import type { AiConnection, AiTask } from "@saas/contracts/photos-ai";
import { aiJobs, controlScope, newId, parseAiConnection, resolveTenant, type AiConnectionRow, type AiConnectionView, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { errorResponse, successResponse } from "../http.js";
import { aiRunner, type Usage } from "./ai-runner.js";
import { agentAt, sendsTo, whyNot, withHome } from "./at-home.js";
import { AiCustodyError, mintAiSecrets, revokeAiSecrets, storeAiSecrets } from "./custody.js";
import { ModelError } from "./model-calls.js";
import { probeTask, type StoredStatus } from "./probe.js";
import { AI_MANIFESTS, aiProvider, readFields, readModels, type Provider } from "./providers.js";
import type { AiRequest } from "./routes.js";
import { outcomeOf } from "./runner.js";

// AI connections (ai-integrations design §1, §2; PXI-1): list, add, change,
// check, remove. Adding one proves what it can do before the row exists. The
// address cannot be changed later: a key goes only to the host it was typed for.

const MAX_CONNECTIONS = 20;

export async function tenantOf(r: AiRequest): Promise<TenantContext | Response> {
  const ctx = await resolveTenant(r.env, r.org, r.actorId);
  return ctx ?? errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, r.requestId);
}

export function toWire(c: AiConnectionView, usage: Usage): AiConnection {
  const u = usage[c.id];
  return {
    id: c.id,
    provider: c.provider,
    label: c.label,
    sendsTo: sendsTo(c),
    models: c.models,
    tasks: Object.fromEntries(Object.entries(c.tasks).map(([t, s]) => [t, { ok: s.ok, model: s.model, latencyMs: s.latencyMs, error: s.error, at: s.at }])),
    state: c.state === "paused" ? "paused" : "active",
    monthlyCallCap: c.call_cap,
    callsThisMonth: u?.calls ?? 0,
    tripped: u?.tripped === "auth" ? "auth" : u?.tripped ? "unavailable" : null,
    createdAt: new Date(c.created_at).toISOString(),
  };
}

const usageOf = (env: Env, ctx: TenantContext): Promise<Usage> => aiRunner<Usage>(env, ctx.tenantId, { op: "usage" }).catch(() => ({}));

function capOf(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1e9 ? (v as number) : undefined;
}

const labelOf = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);

/** Tries every task the provider could do, side by side. */
async function probeAll(env: Env, ctx: TenantContext, p: Provider, v: { id: string; endpoint: string; secrets: Record<string, string>; models: Partial<Record<AiTask, string>>; cap: number | null }) {
  const spend = async () => (await aiRunner<{ ok: boolean }>(env, ctx.tenantId, { op: "admit", connectionId: v.id, cap: v.cap })).ok;
  const found = await Promise.all(p.manifest.tasks.map(async (t) => [t, await probeTask(p, v.endpoint, v.secrets, v.models[t]!, t, spend, withHome(env, ctx.tenantId))] as const));
  const tasks = Object.fromEntries(found.map(([t, f]) => [t, f.status])) as Partial<Record<AiTask, StoredStatus>>;
  const errors = found.flatMap(([, f]) => (f.error ? [f.error] : []));
  const ok = found.some(([, f]) => f.status.ok);
  if (ok) await aiRunner(env, ctx.tenantId, { op: "fixed", connectionId: v.id });
  else if (errors[0]) await aiRunner(env, ctx.tenantId, { op: "report", connectionId: v.id, outcome: outcomeOf(errors[0]) });
  const notNow = (e: unknown) => e instanceof ModelError && (e.code === "unavailable" || e.code === "throttled");
  // Everything it said was "not now": a rented machine that is still starting.
  const starting = errors.length === found.length && errors.every(notNow);
  /** Tasks this check found out nothing about. */
  const untold = new Set<string>(found.flatMap(([t, f]) => (f.capped || notNow(f.error) ? [t] : [])));
  return { tasks, ok, starting, untold };
}

export async function listProviders(r: AiRequest): Promise<Response> {
  return successResponse(AI_MANIFESTS, r.requestId);
}

export async function connections(r: AiRequest): Promise<Response> {
  const ctx = await tenantOf(r);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(r.env, ctx);
  const rows = await scope.select<AiConnectionRow>("photos_ai_connection", { state: { not: "removed" } }, { orderBy: [["created_at", "asc"]] });
  if (r.request.method === "GET") {
    const usage = rows.length ? await usageOf(r.env, ctx) : {};
    return successResponse(rows.map((x) => toWire(parseAiConnection(x), usage)), r.requestId);
  }

  const b = ((await r.request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const p = aiProvider(String(b.provider ?? ""));
  if (!p) return errorResponse("validation_failed", `provider is one of ${AI_MANIFESTS.map((m) => m.id).join(", ")}`, 400, r.requestId);
  if (rows.length >= MAX_CONNECTIONS) return errorResponse("limit_reached", `A workspace can have ${MAX_CONNECTIONS} AI connections`, 409, r.requestId);
  const read = readFields(p, b.fields);
  if ("problems" in read) return errorResponse("validation_failed", "Check what was typed in", 400, r.requestId, { fields: read.problems });
  const agentId = agentAt(read.endpoint);
  const problem = agentId && (await whyNot(r.env, ctx.tenantId, agentId));
  if (problem) return errorResponse("validation_failed", problem, 400, r.requestId, { fields: { agentId: [problem] } });
  const models = readModels(p, b.models);
  if (!models) return errorResponse("validation_failed", "That is not a model name", 400, r.requestId, { fields: { models: ["Not a model name"] } });
  const cap = capOf(b.monthlyCallCap ?? null);
  if (cap === undefined) return errorResponse("validation_failed", "monthlyCallCap is a whole number, or null for no limit", 400, r.requestId);

  const now = Date.now();
  const id = newId("aic", now);
  let ref: string;
  try {
    ref = (await storeAiSecrets(r.env.INTEGRATIONS_WORKER, { orgId: r.org, actorId: r.actorId, provider: p.manifest.id, secrets: read.secrets }, r.requestId)).ref;
  } catch (err) {
    if (err instanceof AiCustodyError) return errorResponse(err.code, "The key could not be stored", err.status, r.requestId);
    throw err;
  }
  const drop = async () => {
    await revokeAiSecrets(r.env.INTEGRATIONS_WORKER, r.org, ref, r.requestId).catch(() => undefined);
    await aiRunner(r.env, ctx.tenantId, { op: "forget", connectionId: id }).catch(() => undefined);
  };
  try {
    const found = await probeAll(r.env, ctx, p, { id, endpoint: read.endpoint, secrets: read.secrets, models, cap });
    if (!found.ok && !(p.manifest.coldStart && found.starting)) {
      await drop();
      return errorResponse("connection_check_failed", "The model did not pass any check", 422, r.requestId, {
        tasks: Object.fromEntries(Object.entries(found.tasks).map(([t, s]) => [t, s.error])),
      });
    }
    await scope.insert("photos_ai_connection", {
      id, provider: p.manifest.id, integration_ref: ref, label: labelOf(b.label) ?? p.manifest.displayName, endpoint: read.endpoint,
      models: JSON.stringify(models), tasks: JSON.stringify(found.tasks), call_cap: cap, state: "active", created_by: r.actorId, created_at: now, updated_at: now,
    });
  } catch (err) {
    await drop();
    throw err;
  }
  return one(r, ctx, id, 201);
}

async function one(r: AiRequest, ctx: TenantContext, id: string, status = 200): Promise<Response> {
  const row = await controlScope(r.env, ctx).first<AiConnectionRow>("photos_ai_connection", { id });
  return successResponse(toWire(parseAiConnection(row!), await usageOf(r.env, ctx)), r.requestId, status);
}

/** Probes a stored connection again and keeps what it finds. */
async function recheck(r: AiRequest, ctx: TenantContext, c: AiConnectionView, models: Partial<Record<AiTask, string>>, cap: number | null): Promise<void> {
  const p = aiProvider(c.provider);
  if (!p) return;
  const secrets = await mintAiSecrets(r.env.INTEGRATIONS_WORKER, r.org, c.integration_ref, r.requestId);
  const found = await probeAll(r.env, ctx, p, { id: c.id, endpoint: c.endpoint, secrets, models, cap });
  // A machine that is asleep, or a cap that is used up, says nothing about what
  // it can do, so it can still do what it could before.
  const tasks = Object.fromEntries(
    Object.entries(found.tasks).map(([t, s]) => {
      const before = c.tasks[t as AiTask];
      return [t, found.untold.has(t) && before?.ok && before.model === s.model ? { ...before, error: s.error } : s];
    }),
  );
  await controlScope(r.env, ctx).update("photos_ai_connection", { id: c.id }, { tasks: JSON.stringify(tasks), models: JSON.stringify(models), updated_at: Date.now() });
}

export async function connection(r: AiRequest): Promise<Response> {
  const ctx = await tenantOf(r);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(r.env, ctx);
  const [id, action] = r.params as [string, string | undefined];
  const row = await scope.first<AiConnectionRow>("photos_ai_connection", { id, state: { not: "removed" } });
  if (!row) return errorResponse("not_found", "No such AI connection", 404, r.requestId);
  const c = parseAiConnection(row);
  try {
    if (action === "probe") {
      await recheck(r, ctx, c, c.models, c.call_cap);
      await hurry(r.env, ctx);
      return await one(r, ctx, id);
    }
    if (r.request.method === "GET") return await one(r, ctx, id);
    if (r.request.method === "DELETE") {
      // Results stay: they are the library's, and can be deleted by model. It
      // stops at once, but is only gone when its key is, so that removing it
      // again tries the key again.
      await scope.update("photos_ai_connection", { id }, { state: "paused", updated_at: Date.now() });
      await revokeAiSecrets(r.env.INTEGRATIONS_WORKER, r.org, c.integration_ref, r.requestId).catch((err: unknown) => {
        if (!(err instanceof AiCustodyError && err.status === 404)) throw err;
      });
      await scope.update("photos_ai_connection", { id }, { state: "removed", updated_at: Date.now() });
      await aiRunner(r.env, ctx.tenantId, { op: "forget", connectionId: id });
      await hurry(r.env, ctx);
      return successResponse({ id, state: "removed" }, r.requestId);
    }

    const b = ((await r.request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const patch: Record<string, string | number | null> = {};
    if (b.label !== undefined) {
      const label = labelOf(b.label);
      if (!label) return errorResponse("validation_failed", "label is required", 400, r.requestId);
      patch.label = label;
    }
    if (b.state !== undefined) {
      if (b.state !== "active" && b.state !== "paused") return errorResponse("validation_failed", "state is active or paused", 400, r.requestId);
      patch.state = b.state;
    }
    const cap = capOf(b.monthlyCallCap);
    if (b.monthlyCallCap !== undefined) {
      if (cap === undefined) return errorResponse("validation_failed", "monthlyCallCap is a whole number, or null for no limit", 400, r.requestId);
      patch.call_cap = cap;
    }
    const p = aiProvider(c.provider);
    const models = b.models === undefined || !p ? null : readModels(p, b.models, c.models);
    if (b.models !== undefined && !models) return errorResponse("validation_failed", "That is not a model name", 400, r.requestId);
    if (Object.keys(patch).length) await scope.update("photos_ai_connection", { id }, { ...patch, updated_at: Date.now() });
    // Another model may do other things, so it is checked before it is used.
    if (models && JSON.stringify(models) !== JSON.stringify(c.models)) await recheck(r, ctx, c, models, cap === undefined ? c.call_cap : cap);
    await hurry(r.env, ctx);
    return await one(r, ctx, id);
  } catch (err) {
    if (err instanceof AiCustodyError) {
      if (r.request.method === "DELETE") return errorResponse(err.code, "It is paused, but its key could not be erased yet. Remove it again in a moment.", err.status, r.requestId);
      return errorResponse(err.status === 404 ? "connection_tripped" : err.code, "The stored key could not be read; add the connection again", err.status === 404 ? 409 : err.status, r.requestId);
    }
    throw err;
  }
}

/** What waits may be able to run now. */
export async function hurry(env: Env, ctx: TenantContext): Promise<void> {
  await aiJobs(env, ctx).hurry();
  await aiRunner(env, ctx.tenantId, { op: "wake" });
}

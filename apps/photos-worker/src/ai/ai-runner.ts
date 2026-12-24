import { DurableObject } from "cloudflare:workers";
import { aiJobs, aiPeople, aiResults, contextForTenant } from "@saas/photos-db";
import type { Env } from "../env.js";
import { admit, clearPause, monthOf, newGovernor, report, type CallOutcome, type GovernorState, type TripReason } from "./governor.js";
import { wakePeople } from "./people-index.js";
import { runRound } from "./runner.js";

// The AiRunner Durable Object (ai-integrations design §4, PXI-3): one per
// tenant, addressed by tenant id. The jobs themselves are rows in the tenant's
// index shard; this wakes for them (its alarm), runs them a round at a time and
// keeps each connection's pace and monthly count. All of a tenant's model
// calls pass here, probes too, which is what makes a cap a cap.

export type RunnerOp = { tenantId: string } & (
  | { op: "wake" }
  | { op: "tend" }
  | { op: "admit"; connectionId: string; cap: number | null }
  | { op: "report"; connectionId: string; outcome: CallOutcome }
  | { op: "fixed"; connectionId: string }
  | { op: "forget"; connectionId: string }
  | { op: "usage" }
);

export type Usage = Record<string, { calls: number; tripped: TripReason | null }>;

const PREFIX = "governor:";

export class AiRunner extends DurableObject<Env> {
  private governors: Map<string, GovernorState> | null = null;

  private async load(): Promise<Map<string, GovernorState>> {
    if (this.governors) return this.governors;
    const saved = await this.ctx.storage.list<GovernorState>({ prefix: PREFIX });
    return (this.governors ??= new Map([...saved].map(([k, v]) => [k.slice(PREFIX.length), v])));
  }

  private of(all: Map<string, GovernorState>, id: string): GovernorState {
    let g = all.get(id);
    if (!g) all.set(id, (g = newGovernor(Date.now())));
    return g;
  }

  private async save(all: Map<string, GovernorState>): Promise<void> {
    for (const [id, g] of all) await this.ctx.storage.put(PREFIX + id, g);
  }

  private async wake(at = Date.now()): Promise<void> {
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) await this.ctx.storage.setAlarm(at);
  }

  async alarm(): Promise<void> {
    const tenantId = await this.ctx.storage.get<string>("tenant");
    if (!tenantId) return;
    const all = await this.load();
    try {
      // One round an alarm: each has its own allowance of time and of database queries.
      const { full } = await runRound(this.env, tenantId, {
        of: (id) => this.of(all, id),
        // Not awaited: the object holds back anything it sends until this is stored.
        changed: (id) => void this.ctx.storage.put(PREFIX + id, this.of(all, id)),
      });
      await this.save(all);
      if (full) return await this.wake();
      const ctx = await contextForTenant(this.env, tenantId, "durable-object:ai-runner");
      const next = ctx ? await aiJobs(this.env, ctx).nextDue() : null;
      if (next !== null) await this.wake(Math.max(next, Date.now() + 1000));
    } catch (err) {
      console.error(JSON.stringify({ at: "ai.alarm", error: err instanceof Error ? err.name : "unknown" }));
      await this.save(all);
      await this.wake(Date.now() + 60_000);
    }
  }

  async fetch(request: Request): Promise<Response> {
    // Its workspace has ended (account-deleted.ts).
    if (request.method === "DELETE") {
      this.governors = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return Response.json({ data: { ok: true } });
    }
    const op = (await request.json().catch(() => null)) as RunnerOp | null;
    if (!op?.tenantId) return Response.json({ error: { code: "invalid", message: "Bad request" } }, { status: 400 });
    if ((await this.ctx.storage.get<string>("tenant")) !== op.tenantId) await this.ctx.storage.put("tenant", op.tenantId);
    const all = await this.load();
    switch (op.op) {
      case "wake":
        await this.wake();
        return Response.json({ data: { ok: true } });
      case "tend": {
        const ctx = await contextForTenant(this.env, op.tenantId, "cron:ai");
        if (!ctx) return Response.json({ data: { ok: true } });
        await aiResults(this.env, ctx).sweep();
        const people = aiPeople(this.env, ctx);
        for (const lib of await people.libraries()) {
          await people.sweep(lib, Date.now());
          if ((await people.waitingCount(lib)) > 0) await wakePeople(this.env, op.tenantId, lib);
        }
        if ((await aiJobs(this.env, ctx).nextDue()) !== null) await this.wake();
        return Response.json({ data: { ok: true } });
      }
      case "admit": {
        // A person asked for this one, so a pause does not stop it; the cap does.
        const data = admit(this.of(all, op.connectionId), op.cap, Date.now(), true);
        await this.save(all);
        return Response.json({ data });
      }
      case "report":
        report(this.of(all, op.connectionId), op.outcome, Date.now());
        await this.save(all);
        return Response.json({ data: { ok: true } });
      case "fixed":
        clearPause(this.of(all, op.connectionId));
        await this.save(all);
        await this.wake();
        return Response.json({ data: { ok: true } });
      case "forget":
        all.delete(op.connectionId);
        await this.ctx.storage.delete(PREFIX + op.connectionId);
        return Response.json({ data: { ok: true } });
      case "usage": {
        const now = Date.now();
        const data: Usage = Object.fromEntries([...all].map(([id, g]) => [id, { calls: g.month === monthOf(now) ? g.calls : 0, tripped: g.pausedUntil > now ? g.reason : null }]));
        return Response.json({ data });
      }
      default:
        return Response.json({ error: { code: "invalid", message: "Unknown op" } }, { status: 400 });
    }
  }
}

type WithoutTenant<T> = T extends unknown ? Omit<T, "tenantId"> : never;

/** A workspace that has ended: its runner forgets which models it had, and how they did. */
export async function forgetRunner(env: Env, tenantId: string): Promise<void> {
  await env.AI_RUNNER?.get(env.AI_RUNNER.idFromName(tenantId)).fetch("https://ai-runner.internal/", { method: "DELETE" });
}

/** Calls a tenant's runner. */
export async function aiRunner<T = { ok: true }>(env: Env, tenantId: string, op: WithoutTenant<RunnerOp>): Promise<T> {
  if (!env.AI_RUNNER) throw new Error("AI_RUNNER is not bound");
  const stub = env.AI_RUNNER.get(env.AI_RUNNER.idFromName(tenantId));
  const res = await stub.fetch("https://ai-runner.internal/", { method: "POST", body: JSON.stringify({ ...op, tenantId }) });
  if (!res.ok) throw new Error(`ai runner answered ${res.status}`);
  return ((await res.json()) as { data: T }).data;
}

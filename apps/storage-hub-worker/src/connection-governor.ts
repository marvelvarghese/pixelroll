import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.js";
import { Governor, initialState, type Acquired, type GovernorState, type Hint, type Outcome, type Reported } from "./governor.js";

// The ConnectionGovernor Durable Object (grand design §1.5): one instance per
// connection, addressed by `<tenant_id>:<connection_id>`. Internal JSON calls
// only, from storage-hub-worker itself.
//
// Its alarm checks the connection (PXH-9): every six hours, or, while the
// breaker is open, as soon as a trial is due, so a connection nobody is using
// comes back by itself.

export interface Who {
  tenantId: string;
  connectionId: string;
}

export type GovernorOp = { who?: Who } & (
  | { op: "acquire"; priority: number; hint: Hint }
  | { op: "report"; lease: string | null; outcome: Outcome; latencyMs?: number; retryAfterMs?: number | null; hint: Hint }
  | { op: "reset"; hint: Hint }
  | { op: "state" }
);

/** The learned rate is worth keeping, not worth a write per request. */
const SAVE_EVERY_MS = 10_000;
const KEY = "governor";
const WHO = "who";
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Checks the connection; false when it is gone and need not be checked again. */
export type Check = (env: Env, who: Who) => Promise<boolean>;

export class ConnectionGovernor extends DurableObject<Env> {
  /** Set by the Worker's entry module: the check needs the adapters, which need this class. */
  static check: Check = async () => true;
  private known = false;
  private governor: Governor | null = null;
  private savedAt = 0;

  private async load(hint: Hint | null): Promise<Governor | null> {
    if (this.governor) return this.governor;
    const saved = await this.ctx.storage.get<GovernorState>(KEY);
    if (!saved && !hint) return null;
    // Two first calls can both get here; the first to finish wins.
    return (this.governor ??= new Governor(saved ?? initialState(hint!, Date.now())));
  }

  private async save(g: Governor, now: boolean): Promise<void> {
    if (!now && Date.now() - this.savedAt < SAVE_EVERY_MS) return;
    this.savedAt = Date.now();
    await this.ctx.storage.put(KEY, g.state);
  }

  /** Whose governor this is, for the alarm; the first call also starts the checks. */
  private async remember(who: Who): Promise<void> {
    if (this.known) return;
    this.known = true;
    if (!(await this.ctx.storage.get<Who>(WHO))) await this.ctx.storage.put(WHO, who);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(this.nextCheck());
  }

  /** Spread out, so that connections made together are not checked together. */
  private nextCheck(): number {
    return Date.now() + CHECK_EVERY_MS * (0.9 + Math.random() * 0.2);
  }

  async alarm(): Promise<void> {
    const who = await this.ctx.storage.get<Who>(WHO);
    if (!who) return;
    const keep = await ConnectionGovernor.check(this.env, who).catch(() => true);
    if (!keep) return this.ctx.storage.deleteAll();
    const g = await this.load(null);
    const next = g?.state.breaker === "open" ? Math.max(g.state.openUntil, Date.now() + 1000) : this.nextCheck();
    await this.ctx.storage.setAlarm(next);
  }

  async fetch(request: Request): Promise<Response> {
    // Whose it was has ended (ended.ts). A call that comes late begins anew, and finds no tenant.
    if (request.method === "DELETE") {
      this.governor = null;
      this.known = false;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return Response.json({ data: null });
    }
    const op = (await request.json().catch(() => null)) as GovernorOp | null;
    if (!op || typeof op !== "object") return Response.json({ error: { code: "invalid", message: "Bad request" } }, { status: 400 });
    if (op.who) await this.remember(op.who);
    const g = await this.load("hint" in op ? op.hint : null);
    switch (op.op) {
      case "state":
        return Response.json({ data: g ? { ...g.state, inFlight: g.inFlight } : null });
      case "acquire": {
        const before = g!.state.breaker;
        const data: Acquired = g!.acquire(op.priority);
        await this.save(g!, g!.state.breaker !== before);
        return Response.json({ data });
      }
      case "report": {
        const data: Reported = g!.report(op.lease, op.outcome, { ...(op.latencyMs === undefined ? {} : { latencyMs: op.latencyMs }), retryAfterMs: op.retryAfterMs ?? null });
        await this.save(g!, data.transition !== null || op.outcome !== "ok");
        // Due when the breaker next allows a trial.
        if (data.breaker === "open") await this.ctx.storage.setAlarm(g!.state.openUntil);
        return Response.json({ data });
      }
      case "reset": {
        const data: Reported = g!.reset();
        await this.save(g!, true);
        return Response.json({ data });
      }
      default:
        return Response.json({ error: { code: "invalid", message: "Unknown op" } }, { status: 400 });
    }
  }
}

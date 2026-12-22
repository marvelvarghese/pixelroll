import { DurableObject } from "cloudflare:workers";
import { Governor, initialState, type Acquired, type GovernorState, type Hint, type Outcome, type Reported } from "./governor.js";

// The ConnectionGovernor Durable Object (grand design §1.5): one instance per
// connection, addressed by `<tenant_id>:<connection_id>`. Internal JSON calls
// only, from storage-hub-worker itself.

export type GovernorOp =
  | { op: "acquire"; priority: number; hint: Hint }
  | { op: "report"; lease: string | null; outcome: Outcome; latencyMs?: number; retryAfterMs?: number | null; hint: Hint }
  | { op: "reset"; hint: Hint }
  | { op: "state" };

/** The learned rate is worth keeping, not worth a write per request. */
const SAVE_EVERY_MS = 10_000;
const KEY = "governor";

export class ConnectionGovernor extends DurableObject {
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

  async fetch(request: Request): Promise<Response> {
    const op = (await request.json().catch(() => null)) as GovernorOp | null;
    if (!op || typeof op !== "object") return Response.json({ error: { code: "invalid", message: "Bad request" } }, { status: 400 });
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

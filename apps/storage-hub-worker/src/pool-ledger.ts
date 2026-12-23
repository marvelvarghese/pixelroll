import { DurableObject } from "cloudflare:workers";
import { Ledger, LedgerError, type LedgerStorage } from "./ledger.js";

// The PoolLedger Durable Object (design §1.5): one instance per tenant pool,
// addressed by name `<tenant_id>:<pool_id>`. Internal JSON calls only, from
// storage-hub-worker itself.

type Op =
  | { op: "ping" }
  | { op: "all" }
  | { op: "set"; connectionId: string; capBytes: number | null; usedBytes: number }
  | { op: "usage"; connectionId: string }
  | { op: "reserve"; connectionId: string; bytes: number; ttlMs?: number }
  | { op: "commit"; reservationId: string; actualBytes?: number }
  | { op: "release"; reservationId: string }
  | { op: "free"; connectionId: string; bytes: number };

export class PoolLedger extends DurableObject {
  private ledger(): Ledger {
    return new Ledger(this.ctx.storage as unknown as LedgerStorage);
  }

  async fetch(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as Op | null;
    if (!body || typeof body !== "object") return Response.json({ error: { code: "invalid", message: "Bad request" } }, { status: 400 });
    const l = this.ledger();
    try {
      switch (body.op) {
        case "ping":
          return Response.json({ data: { ok: true } });
        case "all":
          return Response.json({ data: await l.all() });
        case "set":
          await l.setConnection(body.connectionId, body.capBytes, body.usedBytes);
          return Response.json({ data: await l.usage(body.connectionId) });
        case "usage":
          return Response.json({ data: await l.usage(body.connectionId) });
        case "reserve":
          return Response.json({ data: await l.reserve(body.connectionId, body.bytes, body.ttlMs) });
        case "commit":
          return Response.json({ data: await l.commit(body.reservationId, body.actualBytes) });
        case "release":
          return Response.json({ data: { released: await l.release(body.reservationId) } });
        case "free":
          return Response.json({ data: await l.free(body.connectionId, body.bytes) });
        default:
          return Response.json({ error: { code: "invalid", message: "Unknown op" } }, { status: 400 });
      }
    } catch (err) {
      if (err instanceof LedgerError) {
        const status = err.code === "quota_exceeded" ? 409 : err.code === "not_found" ? 404 : 400;
        return Response.json({ error: { code: err.code, message: err.message } }, { status });
      }
      throw err;
    }
  }
}

/** A typed client for one tenant pool's ledger. */
export function ledgerFor(ns: DurableObjectNamespace, tenantId: string, poolId: string) {
  const stub = ns.get(ns.idFromName(`${tenantId}:${poolId}`));
  const call = async <T>(op: Op): Promise<T> => {
    const res = await stub.fetch("https://pool-ledger.internal/", { method: "POST", body: JSON.stringify(op) });
    const parsed = (await res.json()) as { data?: T; error?: { code: LedgerError["code"]; message: string } };
    if (!res.ok || parsed.data === undefined) throw new LedgerError(parsed.error?.code ?? "invalid", parsed.error?.message ?? `ledger answered ${res.status}`);
    return parsed.data;
  };
  return { call };
}

import { DurableObject } from "cloudflare:workers";
import { Ledger, LedgerError, type LedgerStorage } from "./ledger.js";

// The PoolLedger Durable Object (design §1.5): one instance per tenant pool,
// addressed by name `<tenant_id>:<pool_id>`. Internal JSON calls only, from
// storage-hub-worker itself. A connection can be in several pools, so there is
// one ledger for all of a tenant's (`default`): two would each give out the
// same free bytes.

type Op =
  | { op: "ping" }
  | { op: "all" }
  | { op: "set"; connectionId: string; capBytes: number | null; usedBytes?: number }
  | { op: "quota"; connectionId: string; used: number; total: number | null }
  | { op: "full"; connectionId: string }
  | { op: "usage"; connectionId: string }
  | { op: "reserve"; connectionId: string; bytes: number; ttlMs?: number }
  | { op: "commit"; reservationId: string; actualBytes?: number; connectionId?: string; other?: boolean }
  | { op: "release"; reservationId: string }
  | { op: "free"; connectionId: string; bytes: number }
  | { op: "recount"; connectionId: string; usedBytes: number; changes: number };

async function perform(l: Ledger, body: Op): Promise<unknown> {
  switch (body.op) {
    case "ping":
      return { ok: true };
    case "all":
      return l.all();
    case "set":
      return l.setConnection(body.connectionId, body.capBytes, body.usedBytes);
    case "quota":
      return l.setQuota(body.connectionId, body.used, body.total);
    case "full":
      return l.setFull(body.connectionId);
    case "usage":
      return l.usage(body.connectionId);
    case "reserve":
      return l.reserve(body.connectionId, body.bytes, body.ttlMs);
    case "commit":
      return l.commit(body.reservationId, body.actualBytes, body.connectionId, body.other);
    case "release":
      return { released: await l.release(body.reservationId) };
    case "free":
      return l.free(body.connectionId, body.bytes);
    case "recount":
      return { taken: await l.recount(body.connectionId, body.usedBytes, body.changes) };
    default:
      throw new LedgerError("invalid", "Unknown op");
  }
}

export class PoolLedger extends DurableObject {
  private last: Promise<unknown> = Promise.resolve();

  async fetch(request: Request): Promise<Response> {
    // Whose it was has ended (ended.ts). A call that comes late begins anew, and finds no tenant.
    if (request.method === "DELETE") {
      await (this.last = this.last.then(() => this.ctx.storage.deleteAll()).catch(() => undefined));
      return Response.json({ data: null });
    }
    const body = (await request.json().catch(() => null)) as Op | null;
    if (!body || typeof body !== "object") return Response.json({ error: { code: "invalid", message: "Bad request" } }, { status: 400 });
    // One at a time, start to end: what is read is still so when it is written.
    const mine = this.last.then(() => perform(new Ledger(this.ctx.storage as unknown as LedgerStorage), body));
    this.last = mine.catch(() => undefined);
    try {
      return Response.json({ data: await mine });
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

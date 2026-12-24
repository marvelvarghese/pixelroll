import type { AgentErrorCode } from "@saas/contracts/agents";
import type { AgentStatus } from "./agent-session.js";

// How the rest of storage-hub-worker speaks to a home agent. The caller has
// already found the agent among its own tenant's.

export type WorkAnswer =
  | { ok: true; value: unknown }
  | { ok: false; code: AgentErrorCode | "revoked"; message: string }
  /** Bytes, with the checksum and the few facts the agent sent beside them. */
  | { ok: true; bytes: ReadableStream<Uint8Array>; sha256: string | null; value: unknown };

export interface WorkOptions {
  /** For all of it, the bytes that come back included. */
  timeoutMs?: number;
  /** The most bytes that may come back. */
  maxBytes?: number;
  body?: { stream: ReadableStream<Uint8Array> | Uint8Array; bytes: number; type?: string };
}

export interface AgentLink {
  work(op: string, args: Record<string, unknown>, opts?: WorkOptions): Promise<WorkAnswer>;
  status(): Promise<AgentStatus>;
  /** Ends its channel and makes its token worthless. Safe to ask twice. */
  revoke(): Promise<void>;
  /** The same, and nothing of it is kept: only once its row is revoked. */
  end(): Promise<void>;
}

const HOST = "https://agent-session.internal";
export const WORK_TIMEOUT_MS = 60_000;

const sessionOf = (ns: DurableObjectNamespace, agentId: string) => ns.get(ns.idFromName(agentId));

/** Hands one of the agent's own requests to its object, with the hash of its token in place of the token. */
export function toSession(ns: DurableObjectNamespace, agentId: string, tokenHash: string, path: string, request: Request): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  headers.set("x-agent-id", agentId);
  headers.set("x-agent-token-hash", tokenHash);
  return sessionOf(ns, agentId).fetch(`${HOST}${path}`, { method: request.method, headers, ...(request.body ? { body: request.body } : {}) });
}

export function agentLink(ns: DurableObjectNamespace, agentId: string): AgentLink {
  const ask = async <T>(path: string, method: "GET" | "POST"): Promise<T> => {
    const res = await sessionOf(ns, agentId).fetch(`${HOST}${path}`, { method });
    if (!res.ok) throw new Error(`agent session answered ${res.status}`);
    return ((await res.json()) as { data: T }).data;
  };
  return {
    status: () => ask<AgentStatus>("/status", "GET"),
    revoke: async () => void (await ask("/revoke", "POST")),
    end: async () => void (await ask("/end", "POST")),
    async work(op, args, opts = {}) {
      const headers = new Headers({ "x-agent-work": encodeURIComponent(JSON.stringify({ op, args, timeoutMs: opts.timeoutMs ?? WORK_TIMEOUT_MS })) });
      if (opts.body) {
        headers.set("x-agent-body-bytes", String(opts.body.bytes));
        headers.set("content-type", opts.body.type ?? "application/octet-stream");
      }
      if (opts.maxBytes) headers.set("x-agent-most-bytes", String(opts.maxBytes));
      let res: Response;
      try {
        res = await sessionOf(ns, agentId).fetch(`${HOST}/work`, { method: "POST", headers, ...(opts.body ? { body: opts.body.stream as BodyInit } : {}) });
      } catch {
        // The object was restarted (a deploy, say) with our request in it.
        return { ok: false, code: "unavailable", message: "the agent's connection was cut" };
      }
      if (!res.ok) return { ok: false, code: "unavailable", message: `agent session answered ${res.status}` };
      if (!res.headers.has("x-agent-bytes")) return (await res.json()) as WorkAnswer;
      const said = res.headers.get("x-agent-value");
      let value: unknown = null;
      try {
        value = said ? JSON.parse(decodeURIComponent(said)) : null;
      } catch {
        // It is the agent's word; whoever needs it finds nothing there.
      }
      return { ok: true, bytes: res.body!, sha256: res.headers.get("x-agent-sha256"), value };
    },
  };
}

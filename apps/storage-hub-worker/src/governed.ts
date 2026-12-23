import { AdapterError, type ResumableUploads, type StorageAdapter, type UploadSession } from "@saas/storage-adapters";
import type { GovernorOp } from "./connection-governor.js";
import { CustodyError } from "./custody.js";
import { PRIORITY, type Acquired, type GovernorState, type Hint, type Outcome, type Reported } from "./governor.js";

// Every call to a provider goes through its connection's governor: it waits
// for its turn, and what came of it is reported. A throttled call is tried
// again, more slowly, before anyone hears of it.

export interface GovernorClient {
  acquire(priority: number): Promise<Acquired>;
  report(lease: string | null, outcome: Outcome, detail?: { latencyMs?: number; retryAfterMs?: number | null }): Promise<Reported>;
  reset(): Promise<Reported>;
  state(): Promise<(GovernorState & { inFlight: number }) | null>;
}

export function governorFor(ns: DurableObjectNamespace, tenantId: string, connectionId: string, hint: Hint): GovernorClient {
  const stub = ns.get(ns.idFromName(`${tenantId}:${connectionId}`));
  const who = { tenantId, connectionId };
  const call = async <T>(op: GovernorOp): Promise<T> => {
    const res = await stub.fetch("https://connection-governor.internal/", { method: "POST", body: JSON.stringify({ ...op, who }) });
    if (!res.ok) throw new Error(`governor answered ${res.status}`);
    return ((await res.json()) as { data: T }).data;
  };
  return {
    acquire: (priority) => call({ op: "acquire", priority, hint }),
    report: (lease, outcome, detail = {}) => call({ op: "report", lease, outcome, hint, ...detail }),
    reset: () => call({ op: "reset", hint }),
    state: () => call({ op: "state" }),
  };
}

/** What a failure says about the connection. */
export function outcomeOf(err: unknown): { outcome: Outcome; retryAfterMs: number | null } {
  if (err instanceof AdapterError) {
    const outcome: Outcome = err.code === "throttled" || err.code === "auth" || err.code === "unavailable" ? err.code : "error";
    return { outcome, retryAfterMs: err.retryAfterMs };
  }
  if (err instanceof CustodyError) return { outcome: err.code === "connection_tripped" ? "auth" : "error", retryAfterMs: null };
  // Our own refusals of bad input are not the provider's doing; a failed fetch is a TypeError.
  return { outcome: err instanceof RangeError ? "error" : "unavailable", retryAfterMs: null };
}

export interface GovernedOptions {
  priority?: number;
  /** Told when the breaker opens or closes, to keep the connection's row in step. */
  onTransition?: (t: NonNullable<Reported["transition"]>) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const TRIES = 4;

/** Runs provider calls for one connection. A governor that cannot be reached never stops a call. */
export function runner(governor: GovernorClient, opts: GovernedOptions = {}) {
  const priority = opts.priority ?? PRIORITY.interactive;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? (() => Date.now());
  const patience = priority <= PRIORITY.interactive ? 15_000 : 60_000;

  const turn = async (deadline: number): Promise<string | null> => {
    for (;;) {
      const a = await governor.acquire(priority).catch(() => null);
      if (!a) return null;
      if (a.ok) {
        if (a.waitMs > 0) await sleep(a.waitMs);
        return a.lease;
      }
      if (a.code === "connection_tripped") {
        throw new CustodyError(409, "connection_tripped", a.reason === "auth" ? "The connection lost its access; reconnect it" : "The connection is not answering; it is tried again shortly");
      }
      if (now() + a.retryAfterMs > deadline) throw new CustodyError(429, "provider_rate_limited", "The provider is limiting requests; try again shortly");
      await sleep(a.retryAfterMs);
    }
  };

  return async <T>(work: () => Promise<T>): Promise<T> => {
    const deadline = now() + patience;
    for (let attempt = 1; ; attempt++) {
      const lease = await turn(deadline);
      const started = now();
      try {
        const result = await work();
        await settle(lease, "ok", { latencyMs: now() - started });
        return result;
      } catch (err) {
        const { outcome, retryAfterMs } = outcomeOf(err);
        await settle(lease, outcome, { retryAfterMs });
        if (outcome !== "throttled" || attempt >= TRIES || now() + (retryAfterMs ?? 0) > deadline) throw err;
      }
    }
  };

  async function settle(lease: string | null, outcome: Outcome, detail: { latencyMs?: number; retryAfterMs?: number | null }): Promise<void> {
    const r = await governor.report(lease, outcome, detail).catch(() => null);
    if (r?.transition && opts.onTransition) await opts.onTransition(r.transition).catch(() => undefined);
  }
}

/** The same adapter with every provider call governed. */
export function governed(a: StorageAdapter, run: <T>(work: () => Promise<T>) => Promise<T>): StorageAdapter {
  const session = (s: UploadSession): UploadSession => ({
    partBytes: s.partBytes,
    write: (part) => run(() => s.write(part)),
    complete: () => run(() => s.complete()),
    // Tidying up is not worth waiting for, and must run even when the breaker is open.
    abort: () => s.abort(),
  });
  const resumable = (r: ResumableUploads): ResumableUploads => ({
    maxBytes: r.maxBytes,
    open: (key, opts) => run(() => r.open(key, opts)),
    append: (u, offset, part) => run(() => r.append(u, offset, part)),
    held: (u) => run(() => r.held(u)),
    finish: (u, sums) => run(() => r.finish(u, sums)),
    cancel: (u) => r.cancel(u),
    ...(r.links ? { links: (u, parts) => r.links!(u, parts) } : {}),
  });
  return {
    provider: a.provider,
    label: a.label,
    capabilities: a.capabilities,
    put: (key, body, type, opts) => run(() => a.put(key, body, type, opts)),
    get: (path, opts) => run(() => a.get(path, opts)),
    head: (path) => run(() => a.head(path)),
    find: (key) => run(() => a.find(key)),
    move: (path, key) => run(() => a.move(path, key)),
    delete: (path) => run(() => a.delete(path)),
    overwrite: (path, body, type) => run(() => a.overwrite(path, body, type)),
    list: (opts) => run(() => a.list(opts)),
    quota: () => run(() => a.quota()),
    ...(a.startUpload ? { startUpload: async (key, opts) => session(await run(() => a.startUpload!(key, opts))) } : {}),
    ...(a.changes ? { changes: (cursor) => run(() => a.changes!(cursor)) } : {}),
    ...(a.resumable ? { resumable: resumable(a.resumable) } : {}),
    ...(a.lock
      ? {
          lock: {
            enabled: () => run(() => a.lock!.enabled()),
            get: (path) => run(() => a.lock!.get(path)),
            set: (path, until, mode) => run(() => a.lock!.set(path, until, mode)),
            recover: (path, checksum, opts) => run(() => a.lock!.recover(path, checksum, opts)),
          },
        }
      : {}),
    // Signing happens here; the provider is not called.
    ...(a.presign ? { presign: (path, opts) => a.presign!(path, opts) } : {}),
  };
}

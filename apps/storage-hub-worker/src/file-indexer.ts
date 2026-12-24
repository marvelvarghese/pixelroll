import { DurableObject } from "cloudflare:workers";
import { contextForTenant, controlScope, fileIndex, type TenantContext } from "@saas/photos-db";
import { AdapterError } from "@saas/storage-adapters";
import type { Who } from "./connection-governor.js";
import type { ConnectionRow } from "./connections.js";
import { CustodyError } from "./custody.js";
import type { Env } from "./env.js";
import { PRIORITY } from "./governor.js";
import { newState, step, wake, type IndexState } from "./indexing.js";
import { connectionAdapter } from "./objects.js";
import { probeError } from "./probe.js";

// The FileIndexer Durable Object (PXH-11): one per connection, addressed like
// its governor. Its alarm does the work, page by page; the state is stored after
// each page, so a listing goes on where it was after a restart. Calls go through
// the governor in the background, behind everything a person waits for.

export type IndexerOp = { who: Who } & ({ op: "ensure" } | { op: "scan"; full: boolean } | { op: "stop" } | { op: "status" });

export interface IndexStatus {
  state: IndexState;
  /** Why the last attempt failed, in our words; it is tried again. */
  error: string | null;
}

interface Saved {
  who: Who;
  state: IndexState;
  error: string | null;
  failures: number;
  /** A full listing was asked for while another step was running. */
  full: boolean;
  stopped: boolean;
}

const KEY = "index";
/** One alarm works this long, then lets go; credentials last longer than this. */
const SLICE_MS = 4 * 60 * 1000;
/**
 * And does this many pages. A Worker may make 1,000 requests per invocation, and
 * a page takes about five: the provider, its governor twice, the database.
 */
export const SLICE_PAGES = 120;
export const LOOK_EVERY_MS = 15 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

export class FileIndexer extends DurableObject<Env> {
  private memory: Saved | null = null;
  private working = false;

  private async load(): Promise<Saved | null> {
    // Two first calls can both get here; the first to finish wins.
    const saved = this.memory ?? (await this.ctx.storage.get<Saved>(KEY)) ?? null;
    return (this.memory ??= saved);
  }

  private save(): Promise<void> {
    return this.ctx.storage.put(KEY, this.memory);
  }

  async fetch(request: Request): Promise<Response> {
    // Whose it was has ended (ended.ts). A call that comes late begins anew, and finds no tenant.
    if (request.method === "DELETE") {
      // One at work puts itself away: it finds that it is to stop.
      if (this.working && this.memory) this.memory.stopped = true;
      else {
        this.memory = null;
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
      }
      return Response.json({ data: null });
    }
    const op = (await request.json().catch(() => null)) as IndexerOp | null;
    if (!op?.who) return Response.json({ error: { code: "invalid", message: "Bad request" } }, { status: 400 });
    let s = await this.load();
    if (op.op === "status") return Response.json({ data: s && !s.stopped ? { state: s.state, error: s.error } : null });
    if (op.op === "stop") {
      if (s) {
        s.stopped = true;
        await this.save();
        await this.soon();
      }
      return Response.json({ data: null });
    }
    if (!s || s.stopped) {
      s = this.memory = { who: op.who, state: newState(), error: null, failures: 0, full: false, stopped: false };
      await this.save();
      await this.soon();
    } else if (op.op === "scan") {
      s.failures = 0;
      // Without a change list the only way to look is to list; one that is running will do.
      const { phase, feedCursor } = s.state;
      if ((phase === "idle" || phase === "feed") && (op.full || feedCursor === null)) s.full = true;
      await this.save();
      await this.soon();
    } else if ((await this.ctx.storage.getAlarm()) === null && !this.working) await this.soon();
    return Response.json({ data: { state: s.state, error: s.error } });
  }

  /** The running alarm sets the next one itself when it ends. */
  private async soon(): Promise<void> {
    if (!this.working) await this.ctx.storage.setAlarm(Date.now());
  }

  async alarm(): Promise<void> {
    const s = await this.load();
    if (!s) return;
    this.working = true;
    let wait: number;
    try {
      wait = await this.work(s);
    } catch (err) {
      // Not the provider's fault, whatever it was: the page is done again later.
      console.warn(JSON.stringify({ level: "warn", msg: "storage.index_failed", connection: s.who.connectionId, error: err instanceof Error ? err.message : "unknown" }));
      s.failures++;
      wait = Math.min(HOUR, 60_000 * 2 ** Math.min(s.failures, 6));
    } finally {
      this.working = false;
    }
    if (wait < 0) {
      this.memory = null;
      return this.ctx.storage.deleteAll();
    }
    await this.save();
    // Something was asked for while this ran.
    if (s.full || s.stopped) wait = 0;
    await this.ctx.storage.setAlarm(Date.now() + wait);
  }

  /** Works for a while. Returns how long to wait before the next time; below 0 when there is nothing left to do, ever. */
  private async work(s: Saved): Promise<number> {
    const { tenantId, connectionId } = s.who;
    const ctx = await contextForTenant(this.env, tenantId, "alarm:file-indexer");
    if (!ctx) return -1;
    const files = fileIndex(this.env, ctx, connectionId);
    const until = Date.now() + SLICE_MS;
    const row = await controlScope(this.env, ctx).first<ConnectionRow>("storage_connection", { id: connectionId });
    if (s.stopped || !row || row.state === "removed") {
      while (!(await files.sweep(null))) if (Date.now() > until) return 0;
      return -1;
    }
    // Resuming asks for a look; until then its provider is left alone.
    if (row.state === "paused") return 6 * HOUR;

    if (s.full && s.state.phase === "feed") s.state.phase = "idle";
    wake(s.state, Date.now(), s.full);
    s.full = false;
    // Nothing is due, and the provider need not be asked.
    const idle = () => s.state.phase === "idle";
    if (idle()) return LOOK_EVERY_MS;
    try {
      const { adapter } = await connectionAdapter(this.env, ctx, connectionId, `index_${connectionId}`, { priority: PRIORITY.background });
      for (let pages = 0; !idle(); pages++) {
        if (s.stopped || pages >= SLICE_PAGES || Date.now() > until) return 0;
        await step(s.state, adapter, files, Date.now());
        await this.save();
      }
    } catch (err) {
      if (!(err instanceof AdapterError || err instanceof CustodyError || err instanceof TypeError)) throw err;
      s.error = probeError(err);
      s.failures++;
      return Math.min(HOUR, 60_000 * 2 ** Math.min(s.failures, 6));
    }
    s.error = null;
    s.failures = 0;
    // Spread out, so that connections made together do not all look at once.
    return Math.round(LOOK_EVERY_MS * (0.9 + Math.random() * 0.2));
  }
}

/** Calls a connection's indexer; null where it is not bound or cannot be reached: the index can always wait. */
export async function indexer(env: Env, ctx: TenantContext, connectionId: string, op: { op: "ensure" } | { op: "scan"; full: boolean } | { op: "stop" } | { op: "status" }): Promise<IndexStatus | null> {
  if (!env.FILE_INDEXER) return null;
  const stub = env.FILE_INDEXER.get(env.FILE_INDEXER.idFromName(`${ctx.tenantId}:${connectionId}`));
  try {
    const res = await stub.fetch("https://file-indexer.internal/", { method: "POST", body: JSON.stringify({ ...op, who: { tenantId: ctx.tenantId, connectionId } }) });
    return res.ok ? ((await res.json()) as { data: IndexStatus | null }).data : null;
  } catch {
    return null;
  }
}

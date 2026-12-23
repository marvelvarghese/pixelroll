import { DurableObject } from "cloudflare:workers";
import { contextForTenant, controlScope, fileIndex, indexScope, newId, nextTransfer, replicaChecksumKind, type QueuedTransfer, type TenantContext } from "@saas/photos-db";
import { AdapterError, copyFile, left, removeOurs, removeSource, TransferError, type Copied, type StorageAdapter } from "@saas/storage-adapters";
import { typeOf } from "@saas/media";
import { CustodyError } from "./custody.js";
import type { Env } from "./env.js";
import { indexer } from "./file-indexer.js";
import { LedgerError } from "./ledger.js";
import { connectionAdapter } from "./objects.js";
import { endLargeCopy, handOver, largeCopy, overdue, Waiting, type LargeCopies, type LargeCopy } from "./large-copy.js";
import { ledgerFor } from "./pool-ledger.js";
import { DEFAULT_POOL } from "./store.js";

// The transfer engine (grand design §1.3; PXH-12). One Durable Object per
// tenant takes transfers from the queue in the control database, a few at a
// time, most urgent first: repair before what a person asked to copy or move,
// and that before rebalancing. Uploads do not queue: they go straight to the
// provider, where the governor puts them before everything here.
//
// The order inside a move is what keeps photos safe: copy, prove the copy, point
// the photo's record at it, check that the source is still what was copied, and
// only then remove the source. It can stop anywhere and be done again.

export const TRANSFER_PRIORITY: Record<QueuedTransfer["kind"], number> = { repair: 5, copy: 7, move: 7, drain: 8, rebalance: 9 };
/** One alarm can finish a file of this size; a larger one is copied by an UploadSession (large-copy.ts). */
export const IN_ONE_ALARM = 2 * 1024 ** 3;
const PARALLEL = 3;
export const MAX_ATTEMPTS = 8;
/** New transfers start for this long; one that has started has the rest of the alarm's 15 minutes. */
const START_FOR_MS = 5 * 60 * 1000;
/** A Worker may make 1,000 requests per invocation. A part takes three: the provider, and its governor twice. */
const REQUESTS = 800;
const requestsFor = (bytes: number) => (bytes > TransferQueue.largeFrom ? 40 : 25 + 3 * Math.ceil(bytes / (8 * 1024 * 1024)));
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** How often a large copy is looked at. */
const LOOK_MS = 2 * MINUTE;
/** Longer than an alarm can run, so that no credential ends in the middle of a file. */
const LIFE_SECONDS = 20 * 60;

const nameOf = (t: QueuedTransfer) => `${t.to_connection_id}:${t.target_name.normalize("NFC").toLowerCase()}`;

/** What went wrong, for the API and the transfer's row; `again` when a later try can succeed. */
class Refused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function verdict(err: unknown): { text: string; again: boolean } {
  if (err instanceof TransferError) return { text: `${err.code}: ${err.message}`, again: err.code === "copy_damaged" };
  if (err instanceof Refused || err instanceof LedgerError) return { text: `${err.code}: ${err.message}`, again: false };
  if (err instanceof AdapterError) return { text: `${err.code}: ${err.message}`.slice(0, 300), again: err.code === "throttled" || err.code === "unavailable" || err.code === "auth" };
  if (err instanceof CustodyError) return { text: `${err.code}: ${err.message}`.slice(0, 300), again: err.code !== "not_found" && err.code !== "provider_not_configured" };
  return { text: "unavailable: the transfer was interrupted", again: true };
}

/** Whether a later try would hear the same. */
const ends = (err: unknown): boolean => err instanceof TransferError || err instanceof Refused || err instanceof LedgerError || (err instanceof CustodyError && err.code === "not_found");

interface ReplicaRow {
  id: string;
  asset_id: string | null;
  derivative_id: string | null;
  sha256: string | null;
  locked_until: number | null;
}

export class TransferQueue extends DurableObject<Env> {
  private working = false;
  /** Files over this take the way of large ones; a test's to change. */
  static largeFrom = IN_ONE_ALARM;
  private readonly copies: LargeCopies = {
    get: (id) => this.ctx.storage.get<LargeCopy>(`large:${id}`),
    put: (id, c) => this.ctx.storage.put(`large:${id}`, c),
    delete: (id) => this.ctx.storage.delete(`large:${id}`),
    all: async () => new Map([...(await this.ctx.storage.list<LargeCopy>({ prefix: "large:" }))].map(([k, c]) => [k.slice("large:".length), c])),
  };

  async fetch(request: Request): Promise<Response> {
    const { tenantId } = (await request.json()) as { tenantId: string };
    await this.ctx.storage.put("tenant", tenantId);
    // A running alarm looks at the queue again before it ends.
    if (!this.working) await this.ctx.storage.setAlarm(Date.now());
    return Response.json({ data: null });
  }

  async alarm(): Promise<void> {
    const tenantId = await this.ctx.storage.get<string>("tenant");
    const ctx = tenantId ? await contextForTenant(this.env, tenantId, "alarm:transfer-queue") : null;
    if (!ctx) return this.ctx.storage.deleteAll();
    this.working = true;
    try {
      await this.work(ctx);
    } finally {
      this.working = false;
    }
    const { dueAt } = await nextTransfer(this.env, ctx, Date.now());
    // One whose end could not be written down still says it is running: look again soon.
    const cut = await controlScope(this.env, ctx).count("storage_transfer", { state: "running" });
    const next = cut > 0 ? Math.min(dueAt ?? Infinity, Date.now() + MINUTE) : dueAt;
    if (next !== null) await this.ctx.storage.setAlarm(Math.max(Date.now(), next));
  }

  private async work(ctx: TenantContext): Promise<void> {
    const scope = controlScope(this.env, ctx);
    // Nothing else runs this tenant's transfers, so what says it is running was cut off.
    await scope.update("storage_transfer", { state: "running" }, { state: "queued", updated_at: Date.now() });
    await this.tidy(ctx);
    await this.dropCancelled(ctx);
    const until = Date.now() + START_FOR_MS;
    const running = new Set<Promise<void>>();
    const touched = new Set<string>();
    // Two files going to one name would each find it free, and the second would
    // replace the first: they go one after the other. Some providers ignore case.
    const names = new Set<string>();
    let requests = REQUESTS;
    try {
      for (;;) {
        while (running.size < PARALLEL && Date.now() < until) {
          const { transfer: t } = await nextTransfer(this.env, ctx, Date.now());
          if (!t || names.has(nameOf(t))) break;
          const cost = requestsFor(t.size_bytes);
          // The largest file is more than what may be left, but not more than all of it.
          if (cost > requests && requests < REQUESTS) {
            requests = 0;
            break;
          }
          requests -= cost;
          // Counted as it starts: a file that takes the object down with it is given up in the end.
          const started = await scope.update("storage_transfer", { id: t.id, state: "queued" }, { state: "running", attempts: t.attempts + 1, updated_at: Date.now() });
          if (started === 0) continue;
          names.add(nameOf(t));
          const run: Promise<void> = this.attempt(ctx, { ...t, attempts: t.attempts + 1 }, touched)
            // The others go on; this one is taken up again by a later alarm.
            .catch((err: unknown) => console.warn(JSON.stringify({ level: "warn", msg: "storage.transfer_unrecorded", transfer: t.id, error: err instanceof Error ? err.message : "unknown" })))
            .finally(() => {
              running.delete(run);
              names.delete(nameOf(t));
            });
          running.add(run);
        }
        if (running.size === 0) break;
        await Promise.race(running);
      }
    } finally {
      // Should the loop fail, the alarm runs again: not beside a file that is still under way.
      await Promise.allSettled(running);
    }
    for (const id of touched) await indexer(this.env, ctx, id, { op: "scan", full: false });
  }

  private async attempt(ctx: TenantContext, t: QueuedTransfer, touched: Set<string>): Promise<void> {
    const scope = controlScope(this.env, ctx);
    const now = () => Date.now();
    try {
      if (t.attempts > MAX_ATTEMPTS) throw new Refused("gave_up", "it was cut off too many times");
      await this.transfer(ctx, t, touched);
      await scope.atomically([
        scope.updateStatement("storage_transfer", { id: t.id }, { state: "done", error: null, updated_at: now() }),
        scope.updateStatement("storage_transfer_file", { transfer_id: t.id }, { finished_at: now() }),
      ]);
    } catch (err) {
      const copy = await this.copies.get(t.id);
      // While a large copy is on its way, what fails here is only the looking in: the session has tries of its own.
      if (err instanceof Waiting || (copy && !overdue(copy) && !ends(err))) {
        // Not a try: a copy of many gigabytes is looked at many times. If it was cancelled meanwhile, it stays so.
        await scope.atomically([
          scope.updateStatement("storage_transfer", { id: t.id, state: "running" }, { state: "queued", attempts: t.attempts - 1, error: null, updated_at: now() }),
          scope.updateStatement("storage_transfer_file", { transfer_id: t.id }, { not_before: now() + LOOK_MS }),
        ]);
        return;
      }
      await endLargeCopy(this.env, this.copies, t.id).catch(() => undefined);
      const { text, again } = verdict(err);
      const retry = again && t.attempts < MAX_ATTEMPTS;
      await scope.atomically([
        scope.updateStatement("storage_transfer", { id: t.id }, { state: retry ? "queued" : "failed", error: text, updated_at: now() }),
        scope.updateStatement("storage_transfer_file", { transfer_id: t.id }, retry ? { not_before: now() + Math.min(60 * MINUTE, MINUTE * 2 ** (t.attempts - 1)) } : { finished_at: now() }),
      ]);
    }
  }

  private async transfer(ctx: TenantContext, t: QueuedTransfer, touched: Set<string>): Promise<void> {
    const env = this.env;
    const scope = controlScope(env, ctx);
    const requestId = `transfer_${t.id}`;
    const opened = async (id: string) => connectionAdapter(env, ctx, id, requestId, { priority: t.priority, minSeconds: LIFE_SECONDS });
    const from = await opened(t.from_connection_id);
    const to = await opened(t.to_connection_id);
    const moves = t.kind !== "copy" && t.kind !== "repair";
    if (from.row.state === "paused") throw new Refused("connection_paused", "the source is paused");
    if (to.row.state !== "active" || (to.row.mode !== "rw" && to.row.mode !== "append")) throw new Refused("connection_read_only", "the destination takes no new files");
    if (moves && from.row.mode !== "rw") throw new Refused("connection_read_only", "files on the source may not be removed");
    if (t.from_connection_id === t.to_connection_id) throw new Refused("validation_failed", "both ends are the same connection");

    const replicas = indexScope(env, ctx);
    // The photo's record, when this file is a copy PixelRoll keeps.
    const held = moves ? await replicas.select<ReplicaRow>("photos_replica", { connection_id: t.from_connection_id, path: t.source_ref }) : [];
    for (const r of held) {
      if (r.locked_until !== null && r.locked_until > Date.now()) throw new Refused("locked", "this copy is locked against removal");
      const same = { connection_id: t.to_connection_id, state: { in: ["ok", "suspect", "pending", "draining"] } };
      const there = await replicas.count("photos_replica", r.asset_id ? { ...same, asset_id: r.asset_id } : { ...same, derivative_id: r.derivative_id });
      // Two copies in one place would be one copy.
      if (there > 0) throw new Refused("copy_there", "the destination already holds a copy of this photo");
    }

    for (const [id, c] of await this.copies.all()) if (id !== t.id && c.name === nameOf(t)) throw new Waiting();
    if (t.size_bytes > TransferQueue.largeFrom) return this.large(ctx, t, from.adapter, to.adapter, held, moves, touched);

    // A move that was cut off after its source was removed.
    if (moves && t.target_ref && held.length === 0 && !(await from.adapter.head(t.source_ref)) && (await to.adapter.head(t.target_ref))) return;

    const ledger = env.POOL_LEDGER ? ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL) : null;
    const reservation = ledger ? await ledger.call<{ id: string }>({ op: "reserve", connectionId: t.to_connection_id, bytes: Math.max(1, t.size_bytes) }) : null;
    let copied: Copied;
    try {
      copied = await copyFile(from.adapter, t.source_ref, to.adapter, t.target_name, {
        same: moves && !t.began ? "refuse" : "keep",
        begin: async () => void (await scope.update("storage_transfer_file", { transfer_id: t.id }, { began: 1 })),
      });
    } catch (err) {
      if (ledger && reservation) await ledger.call({ op: "release", reservationId: reservation.id }).catch(() => undefined);
      throw err;
    }
    // One that was there before is counted already, unless we were cut off before we could.
    if (ledger && reservation) await ledger.call(copied.already && !(t.began && !t.target_ref) ? { op: "release", reservationId: reservation.id } : { op: "commit", reservationId: reservation.id, actualBytes: copied.stored.sizeBytes }).catch(() => undefined);
    await this.settle(ctx, t, copied, held, moves, from.adapter, to.adapter, touched);
  }

  /** A file too large for one alarm (large-copy.ts). The source goes last, when nothing that can still go wrong would take the copy away. */
  private async large(ctx: TenantContext, t: QueuedTransfer, from: StorageAdapter, to: StorageAdapter, held: ReplicaRow[], moves: boolean, touched: Set<string>): Promise<void> {
    const { env, copies } = this;
    let copied = (await copies.get(t.id))?.copied;
    if (!copied) {
      const c = await largeCopy(env, ctx, copies, {
        id: t.id, targetRef: t.target_ref, name: t.target_name, nameKey: nameOf(t), contentType: typeOf("", t.source_name) ?? "application/octet-stream",
        from: { connectionId: t.from_connection_id, ref: t.source_ref, adapter: from },
        to: { connectionId: t.to_connection_id, adapter: to },
        begin: async () => void (await controlScope(env, ctx).update("storage_transfer_file", { transfer_id: t.id }, { began: 1 })),
        refuse: (code, message) => new Refused(code, message),
      });
      if (!c) {
        if (moves && (await from.head(t.source_ref))) throw new TransferError("source_changed", "it was copied before, and what is there now was not compared with it, so it was not removed");
        return;
      }
      if (!c.already) await this.record(ctx, t, c, moves ? held : [], to, touched);
      copied = { ...c, photo: held.length > 0 };
      await handOver(env, copies, t.id, copied);
    }
    if (moves) await this.removal(ctx, t, copied, copied.photo, from);
    await endLargeCopy(env, copies, t.id);
  }

  /** The copy is there and proven: it is written down, and a move is brought to its end. */
  private async settle(ctx: TenantContext, t: QueuedTransfer, copied: Copied, held: ReplicaRow[], moves: boolean, from: StorageAdapter, to: StorageAdapter, touched: Set<string>): Promise<void> {
    await this.record(ctx, t, copied, moves ? held : [], to, touched);
    if (moves) await this.removal(ctx, t, copied, held.length > 0, from);
  }

  private async record(ctx: TenantContext, t: QueuedTransfer, copied: Copied, held: ReplicaRow[], to: StorageAdapter, touched: Set<string>): Promise<void> {
    await controlScope(this.env, ctx).update("storage_transfer_file", { transfer_id: t.id }, {
      target_ref: copied.stored.path,
      checksum: copied.stored.providerChecksum,
      checksum_kind: copied.stored.checksumKind,
      sha256: copied.sha256,
      verified_by: copied.verifiedBy,
      size_bytes: copied.stored.sizeBytes,
    });
    await this.note(ctx, t.to_connection_id, to, { ...copied, name: t.target_name }, touched);
    if (held.length) await this.repoint(ctx, t, held, copied, to);
  }

  private async removal(ctx: TenantContext, t: QueuedTransfer, copied: Copied, photo: boolean, from: StorageAdapter): Promise<void> {
    const { env } = this;
    await removeSource(from, t.source_ref, copied.source);
    if (env.POOL_LEDGER && photo) await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call({ op: "free", connectionId: t.from_connection_id, bytes: copied.source.sizeBytes }).catch(() => undefined);
    // The next listing says the same.
    await fileIndex(env, ctx, t.from_connection_id).forget([{ path: t.source_ref }]).catch(() => undefined);
  }

  /** The photo's record now names the new copy. Only then may the old file go. */
  private async repoint(ctx: TenantContext, t: QueuedTransfer, held: ReplicaRow[], copied: Copied, to: StorageAdapter): Promise<void> {
    // The same bytes that were there before are not ours to delete.
    const undo = async (err: TransferError): Promise<never> => {
      throw copied.already || (await removeOurs(to, copied.stored)) ? err : left(err);
    };
    // The bytes PixelRoll was given, not merely the ones the source has now.
    if (held.some((r) => r.sha256 !== null && r.sha256 !== copied.sha256)) return undo(new TransferError("source_damaged", "this copy is not the photo that was uploaded"));
    const scope = indexScope(this.env, ctx);
    const now = Date.now();
    const changed = await scope.update("photos_replica", { connection_id: t.from_connection_id, path: t.source_ref }, {
      connection_id: t.to_connection_id,
      path: copied.stored.path,
      provider_checksum: copied.stored.providerChecksum,
      checksum_kind: replicaChecksumKind(copied.stored.checksumKind),
      state: "ok",
      verified_at: now,
    });
    if (changed === 0) return undo(new TransferError("source_changed", "the photo's copies were changed at the same time"));
    await scope.atomically(held.map((r) => scope.insertStatement("photos_change", { id: newId("chg", now), entity: "replica", entity_id: r.id, op: "upsert", at: now })));
  }

  /** The file index of a connection without a change list hears of the new file here; the others are asked to look. */
  private async note(ctx: TenantContext, connectionId: string, adapter: StorageAdapter, c: Copied & { name: string }, touched: Set<string>): Promise<void> {
    if (adapter.changes) return void touched.add(connectionId);
    const { path, sizeBytes, providerChecksum, checksumKind, modifiedAt } = c.stored;
    await fileIndex(this.env, ctx, connectionId).save([{ ref: path, name: c.name, sizeBytes, checksum: providerChecksum, checksumKind, modifiedAt: modifiedAt ?? null }], Date.now());
  }

  /** Large copies whose transfer has ended without them: cancelled on the way, or cut off at the very end. */
  private async dropCancelled(ctx: TenantContext): Promise<void> {
    const all = [...(await this.copies.all()).keys()];
    if (!all.length) return;
    const going = await controlScope(this.env, ctx).select<{ id: string }>("storage_transfer", { id: { in: all.slice(0, 90) }, state: { in: ["queued", "running"] } }, { columns: ["id"] });
    const still = new Set(going.map((t) => t.id));
    // A finished transfer's copy was handed over before it was finished, so this deletes none.
    for (const id of all.slice(0, 90)) if (!still.has(id)) await endLargeCopy(this.env, this.copies, id).catch(() => undefined);
  }

  /** Forgets what finished a month ago. */
  private async tidy(ctx: TenantContext): Promise<void> {
    const scope = controlScope(this.env, ctx);
    const old = await scope.select<{ id: string }>("storage_transfer", { state: { in: ["done", "canceled", "failed"] }, updated_at: { lt: Date.now() - KEEP_MS } }, { columns: ["id"], limit: 80 });
    if (!old.length) return;
    const ids = old.map((o) => o.id);
    await scope.atomically([scope.deleteStatement("storage_transfer_file", { transfer_id: { in: ids } }), scope.deleteStatement("storage_transfer", { id: { in: ids } })]);
  }
}

/** Sets a tenant's queue going. The queue is in the database: a call that fails is made up for by the next. */
export async function wakeTransfers(env: Env, tenantId: string): Promise<void> {
  if (!env.TRANSFER_QUEUE) return;
  await env.TRANSFER_QUEUE.get(env.TRANSFER_QUEUE.idFromName(tenantId))
    .fetch("https://transfer-queue.internal/", { method: "POST", body: JSON.stringify({ tenantId }) })
    .catch(() => undefined);
}

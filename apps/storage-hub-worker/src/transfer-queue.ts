import { DurableObject } from "cloudflare:workers";
import { contextForTenant, controlScope, fileIndex, indexScope, newId, nextTransfer, replicaChecksumKind, trashStatements, type QueuedTransfer, type TenantContext } from "@saas/photos-db";
import { AdapterError, copyFile, left, removeOurs, removeSource, TransferError, type Copied, type StorageAdapter } from "@saas/storage-adapters";
import { typeOf } from "@saas/media";
import { audit } from "./alerts.js";
import { CustodyError } from "./custody.js";
import type { Env } from "./env.js";
import { indexer } from "./file-indexer.js";
import { wakeKeeper } from "./keeper.js";
import { LedgerError } from "./ledger.js";
import { connectionAdapter } from "./objects.js";
import { endLargeCopy, handOver, largeCopy, overdue, Waiting, type LargeCopies, type LargeCopy } from "./large-copy.js";
import { healed } from "./scrub.js";
import { giveBack, withRoom } from "./space.js";

// The transfer engine (grand design §1.3; PXH-12). One Durable Object per
// tenant takes transfers from the queue in the control database, a few at a
// time, most urgent first: repair before what a person asked to copy or move,
// and that before rebalancing. Uploads do not queue: they go straight to the
// provider, where the governor puts them before everything here.
//
// The order inside a move is what keeps photos safe: copy, prove the copy, point
// the photo's record at it, check that the source is still what was copied, and
// only then remove the source. It can stop anywhere and be done again.
//
// A copy the keeper asked for (keeper.ts) is a copy, whatever its kind: when it
// is proven it is written down as one of the photo's, if the photo is still
// there and still that file, and it removes nothing.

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

/** After a copy failed for good, the keeper looks at its photo again: an hour later, then two, up to a day. */
const lookAgainMs = (failures: number) => 60 * MINUTE * Math.min(24, 2 ** failures);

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
  /** A photo's own copies came to an end, one way or the other: the keeper has something to look at. */
  private news = false;
  /** Copies made good in this alarm, by connection. */
  private readonly repaired = new Map<string, string[]>();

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
      if (this.news) await wakeKeeper(this.env, ctx.tenantId);
      this.news = false;
      await this.report(ctx).catch(() => undefined);
    }
    const { dueAt } = await nextTransfer(this.env, ctx, Date.now());
    // One whose end could not be written down still says it is running: look again soon.
    const cut = await controlScope(this.env, ctx).count("storage_transfer", { state: "running" });
    const next = cut > 0 ? Math.min(dueAt ?? Infinity, Date.now() + MINUTE) : dueAt;
    if (next !== null) await this.ctx.storage.setAlarm(Math.max(Date.now(), next));
  }

  /** One event for each connection, not one for each copy. */
  private async report(ctx: TenantContext): Promise<void> {
    const done = [...this.repaired];
    this.repaired.clear();
    for (const [id, assetIds] of done) {
      const row = await controlScope(this.env, ctx).first<{ id: string; label: string; provider: string }>("storage_connection", { id });
      if (row) await audit(this.env, ctx, "photos.replica.repaired", row, `${assetIds.length} ${assetIds.length === 1 ? "copy" : "copies"} on "${row.label}" made good`, { payload: { copies: assetIds.length, assetIds: [...new Set(assetIds)].slice(0, 100) } });
    }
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
      if (t.asset_id) await this.tell(ctx, t, null);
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
      if (t.asset_id && !retry) {
        await this.sweepUp(ctx, t).catch(() => undefined);
        await this.tell(ctx, t, err);
      }
    }
  }

  /** The photo is looked at again: at once when its copy was made, later when it was not. */
  private async tell(ctx: TenantContext, t: QueuedTransfer, err: unknown): Promise<void> {
    this.news = true;
    const s = indexScope(this.env, ctx);
    const at = { asset_id: t.asset_id };
    if (err === null) return void (await s.update("photos_repair", at, { not_before: 0, attempts: 0 }));
    // It has its copies where they are. Moving one was for the sake of order, and is let be.
    if (t.kind === "rebalance") await s.delete("photos_copy_move", at);
    // The copy it was made from is not what its row says: the next try uses another.
    const code = err instanceof TransferError ? err.code : null;
    const from = { ...(t.derivative_id ? { derivative_id: t.derivative_id } : at), connection_id: t.from_connection_id, path: t.source_ref, state: "ok" };
    if ((code === "source_damaged" || code === "source_gone") && (await s.update("photos_replica", from, { state: code === "source_gone" ? "missing" : "suspect" })) > 0) return void (await s.update("photos_repair", at, { not_before: 0 }));
    const row = await s.first<{ attempts: number }>("photos_repair", at);
    if (row) await s.update("photos_repair", at, { attempts: row.attempts + 1, not_before: Date.now() + lookAgainMs(row.attempts) });
  }

  /** What a copy that came to nothing left behind. Its name was its own, so the file is too; unless a row names it after all. */
  private async sweepUp(ctx: TenantContext, t: QueuedTransfer): Promise<void> {
    const { began } = (await controlScope(this.env, ctx).first<{ began: number }>("storage_transfer_file", { transfer_id: t.id })) ?? { began: 0 };
    if (!began) return;
    const { adapter } = await connectionAdapter(this.env, ctx, t.to_connection_id, `transfer_${t.id}`, { priority: t.priority });
    const file = await adapter.find(t.target_name);
    if (file && (await indexScope(this.env, ctx).count("photos_replica", { connection_id: t.to_connection_id, path: file.path })) === 0) await adapter.delete(file.path);
  }

  private async transfer(ctx: TenantContext, t: QueuedTransfer, touched: Set<string>): Promise<void> {
    const env = this.env;
    const scope = controlScope(env, ctx);
    const requestId = `transfer_${t.id}`;
    const opened = async (id: string) => connectionAdapter(env, ctx, id, requestId, { priority: t.priority, minSeconds: LIFE_SECONDS });
    const from = await opened(t.from_connection_id);
    const to = await opened(t.to_connection_id);
    const moves = !t.asset_id && t.kind !== "copy" && t.kind !== "repair";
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

    const sha1 = await this.givenSha1(ctx, t, held);
    for (const [id, c] of await this.copies.all()) if (id !== t.id && c.name === nameOf(t)) throw new Waiting();
    if (t.size_bytes > TransferQueue.largeFrom) return this.large(ctx, t, from.adapter, to.adapter, held, moves, touched, sha1);

    // A move that was cut off after its source was removed.
    if (moves && t.target_ref && held.length === 0 && !(await from.adapter.head(t.source_ref)) && (await to.adapter.head(t.target_ref))) return;

    const copied: Copied & { sizeBytes: number } = await withRoom(
      env,
      ctx,
      t.to_connection_id,
      t.size_bytes,
      async () => {
        const c = await copyFile(from.adapter, t.source_ref, to.adapter, t.target_name, {
          same: moves && !t.began ? "refuse" : "keep",
          begin: async () => void (await scope.update("storage_transfer_file", { transfer_id: t.id }, { began: 1 })),
          ...(sha1 ? { sha1 } : {}),
        });
        return { ...c, sizeBytes: c.stored.sizeBytes };
      },
      // One that was there before is counted already, unless we were cut off before we could.
      { counted: (c) => !c.already || (Boolean(t.began) && !t.target_ref), other: !t.asset_id && held.length === 0 },
    );
    await this.arrived(ctx, t, copied, held, to.adapter, touched, false);
    if (moves) await this.removal(ctx, t, copied, held.length > 0, from.adapter);
  }

  /**
   * What the photo's own file must hash to, where its copy has no SHA-256 to
   * go by: one that its owner's browser sent to the storage directly.
   */
  private async givenSha1(ctx: TenantContext, t: QueuedTransfer, held: ReplicaRow[]): Promise<string | null> {
    const s = indexScope(this.env, ctx);
    if (t.asset_id) {
      const known = t.derivative_id || (await s.count("photos_replica", { asset_id: t.asset_id, connection_id: t.from_connection_id, path: t.source_ref, sha256: null })) === 0;
      return known ? null : t.checksum_sha1;
    }
    const of = held.find((r) => r.asset_id !== null && r.sha256 === null)?.asset_id;
    return of ? ((await s.first<{ checksum_sha1: string }>("photos_asset", { id: of }, { columns: ["checksum_sha1"] }))?.checksum_sha1 ?? null) : null;
  }

  /** A file too large for one alarm (large-copy.ts). The source goes last, when nothing that can still go wrong would take the copy away. */
  private async large(ctx: TenantContext, t: QueuedTransfer, from: StorageAdapter, to: StorageAdapter, held: ReplicaRow[], moves: boolean, touched: Set<string>, sha1: string | null): Promise<void> {
    const { env, copies } = this;
    let copied = (await copies.get(t.id))?.copied;
    if (!copied) {
      const c = await largeCopy(env, ctx, copies, {
        id: t.id, targetRef: t.target_ref, name: t.target_name, nameKey: nameOf(t), contentType: typeOf("", t.source_name) ?? "application/octet-stream",
        from: { connectionId: t.from_connection_id, ref: t.source_ref, adapter: from },
        to: { connectionId: t.to_connection_id, adapter: to },
        other: !t.asset_id && held.length === 0,
        sha1,
        begin: async () => void (await controlScope(env, ctx).update("storage_transfer_file", { transfer_id: t.id }, { began: 1 })),
        refuse: (code, message) => new Refused(code, message),
      });
      if (!c) {
        if (moves && (await from.head(t.source_ref))) throw new TransferError("source_changed", "it was copied before, and what is there now was not compared with it, so it was not removed");
        return;
      }
      if (!c.already) await this.arrived(ctx, t, c, held, to, touched, true);
      copied = { ...c, photo: held.length > 0 };
      await handOver(env, copies, t.id, copied);
    }
    if (moves) await this.removal(ctx, t, copied, copied.photo, from);
    await endLargeCopy(env, copies, t.id);
  }

  /** The copy is there and proven: it is written down. `session`: an UploadSession still has it, and takes it away when this fails. */
  private async arrived(ctx: TenantContext, t: QueuedTransfer, copied: Copied, held: ReplicaRow[], to: StorageAdapter, touched: Set<string>, session: boolean): Promise<void> {
    await controlScope(this.env, ctx).update("storage_transfer_file", { transfer_id: t.id }, {
      target_ref: copied.stored.path,
      checksum: copied.stored.providerChecksum,
      checksum_kind: copied.stored.checksumKind,
      sha256: copied.sha256,
      verified_by: copied.verifiedBy,
      size_bytes: copied.stored.sizeBytes,
    });
    await this.note(ctx, t.to_connection_id, to, { ...copied, name: t.target_name }, touched);
    if (t.asset_id) return this.record(ctx, { ...t, asset_id: t.asset_id }, copied, to, session);
    if (held.length) await this.repoint(ctx, t, held, copied, to, session);
  }

  private async removal(ctx: TenantContext, t: QueuedTransfer, copied: Copied, photo: boolean, from: StorageAdapter): Promise<void> {
    await removeSource(from, t.source_ref, copied.source);
    if (photo) await giveBack(this.env, ctx, t.from_connection_id, copied.source.sizeBytes);
    // The next listing says the same.
    await fileIndex(this.env, ctx, t.from_connection_id).forget([{ path: t.source_ref }]).catch(() => undefined);
  }

  /** A copy that came to nothing after all goes again, if it is still the file we wrote. */
  private async undo(ctx: TenantContext, t: QueuedTransfer, copied: Copied, to: StorageAdapter, session: boolean, err: TransferError): Promise<never> {
    if (session) throw err;
    if (!(await removeOurs(to, copied.stored))) throw left(err);
    await giveBack(this.env, ctx, t.to_connection_id, copied.stored.sizeBytes);
    throw err;
  }

  /** Writes a proven copy down as one of the photo's. A photo that was deleted or given another file meanwhile gets none, and the copy goes. */
  private async record(ctx: TenantContext, t: QueuedTransfer & { asset_id: string }, copied: Copied, to: StorageAdapter, session: boolean): Promise<void> {
    const s = indexScope(this.env, ctx);
    const now = Date.now();
    const { path, providerChecksum, checksumKind, sizeBytes } = copied.stored;
    const here = { connection_id: t.to_connection_id, path };
    // Cut off after this was done and before anybody heard.
    if ((await s.count("photos_replica", here)) > 0) return void (t.replaces && (await healed(this.env, ctx, t.replaces)));
    // The name was made up for this copy, so a file found there on a second try is this one too.
    const undo = (err: TransferError): Promise<never> => this.undo(ctx, t, copied, to, session, err);
    const of = t.derivative_id ? { derivative_id: t.derivative_id } : { asset_id: t.asset_id };
    const from = await s.first<{ sha256: string | null }>("photos_replica", { ...of, connection_id: t.from_connection_id, path: t.source_ref });
    // The bytes PixelRoll was given, not merely the ones the source has now.
    if (!from) return undo(new TransferError("source_changed", "the photo's copies were changed at the same time"));
    if (from.sha256 && from.sha256 !== copied.sha256) return undo(new TransferError("source_damaged", "this copy is not the photo that was uploaded"));
    const old = t.replaces ? await s.first<{ path: string; size_bytes: number; state: string }>("photos_replica", { id: t.replaces, state: { in: ["missing", "suspect"] } }) : null;
    const id = newId("rep", now);
    const [written] = await s.atomically([
      s.insertWhenStatement(
        "photos_replica",
        { id, ...of, ...here, provider_checksum: providerChecksum, checksum_kind: replicaChecksumKind(checksumKind), sha256: from.sha256 ?? (t.derivative_id ? null : copied.sha256), size_bytes: sizeBytes, state: "ok", verified_at: now, created_at: now },
        { exists: [["photos_asset", { id: t.asset_id, checksum_sha1: t.checksum_sha1 }], ...(t.derivative_id ? [["photos_derivative", { id: t.derivative_id }] as ["photos_derivative", { id: string }]] : [])], absent: [["photos_replica", { ...of, connection_id: t.to_connection_id, state: "ok" }]] },
      ),
      ...(old ? [s.deleteStatement("photos_replica", { id: t.replaces, state: { in: ["missing", "suspect"] } })] : []),
      // The damaged file is still there. Little use to anyone, but it is somebody's photo: it goes by way of the trash.
      ...(old?.state === "suspect" ? [...(t.derivative_id ? [s.insertStatement("photos_file_delete", { id: newId("fdl", now), connection_id: t.to_connection_id, path: old.path, size_bytes: old.size_bytes, created_at: now })] : trashStatements(s, [{ connection_id: t.to_connection_id, path: old.path, size_bytes: old.size_bytes, provider_checksum: null }], now))] : []),
      s.insertStatement("photos_change", { id: newId("chg", now), entity: "replica", entity_id: id, op: "upsert", at: now }),
    ]);
    if (written === 0) return undo(new TransferError("source_changed", "the photo was deleted or changed meanwhile"));
    if (!old) return;
    await healed(this.env, ctx, t.replaces!);
    this.repaired.set(t.to_connection_id, [...(this.repaired.get(t.to_connection_id) ?? []), t.asset_id]);
  }

  /** The photo's record now names the new copy. Only then may the old file go. */
  private async repoint(ctx: TenantContext, t: QueuedTransfer, held: ReplicaRow[], copied: Copied, to: StorageAdapter, session: boolean): Promise<void> {
    // The same bytes that were there before are not ours to delete.
    const undo = async (err: TransferError): Promise<never> => {
      if (copied.already) throw err;
      return this.undo(ctx, t, copied, to, session, err);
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
    const old = await scope.select<{ id: string }>("storage_transfer", { state: { in: ["done", "canceled", "failed"] }, updated_at: { lt: Date.now() - KEEP_MS } }, { columns: ["id"], limit: 500 });
    if (!old.length) return;
    const ids = old.map((o) => o.id);
    await scope.atomically([scope.deleteStatement("storage_transfer_copy", { transfer_id: { in: ids } }), scope.deleteStatement("storage_transfer_file", { transfer_id: { in: ids } }), scope.deleteStatement("storage_transfer", { id: { in: ids } })]);
  }
}

/** Sets a tenant's queue going. The queue is in the database: a call that fails is made up for by the next. */
export async function wakeTransfers(env: Env, tenantId: string): Promise<void> {
  if (!env.TRANSFER_QUEUE) return;
  await env.TRANSFER_QUEUE.get(env.TRANSFER_QUEUE.idFromName(tenantId))
    .fetch("https://transfer-queue.internal/", { method: "POST", body: JSON.stringify({ tenantId }) })
    .catch(() => undefined);
}

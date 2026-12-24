import { DurableObject } from "cloudflare:workers";
import { extensionOf } from "@saas/media";
import { shardBytes } from "@saas/storage-adapters";
import { bytesByConnection, contextForTenant, controlScope, indexScope, type TenantContext } from "@saas/photos-db";
import { audit } from "./alerts.js";
import type { Env } from "./env.js";
import { ASSET_COLUMNS, type AssetRow } from "./facts.js";
import type { ConnectionUsage } from "./ledger.js";
import { DEFAULT_POOL, layoutOf, type Layout } from "./placement.js";
import { ledgerFor } from "./pool-ledger.js";
import { lockCopy, recoverLocked } from "./lock.js";
import { dropMoves, movedOne, rebalanceStep } from "./rebalance.js";
import { removeCopy, wholeStand } from "./removal.js";
import { goingShard, removeShard } from "./shards.js";
import { healed, scrubPage, type ScrubJob } from "./scrub.js";
import { assetPage, look, makeable, note, reasonOf, removable, unmade, type CopyRow, type Item, type Look } from "./survey.js";
import { trashDueAt, trashStep } from "./trash.js";
import { TransferQueue, wakeTransfers } from "./transfer-queue.js";
import { enqueue, type NewTransfer } from "./transfers.js";

// The keeper (placement design §1, §2a; PXP-7, PXP-8, PXP-15): one Durable
// Object per tenant sees to it that every photo has the copies it should have,
// where it should have them. Filling a new backup, repairing what a scrub
// found, emptying a connection and following a changed policy are one thing: a
// photo is compared with its rule, and what is missing is copied before what is
// too much is removed.
//
// Two parts, both of which can stop anywhere:
//   survey   goes over every photo once, after something changed for all of them
//            (a connection, a role, a policy), and puts in the queue
//            (`photos_repair`) those that are not as they should be
//   mend     takes the most urgent from the queue, looks again, and asks the
//            transfer queue for copies or removes what is no longer needed
//
// One object per tenant, so no two plan for one photo at once; removal.ts holds
// even if they did.

export interface Wake {
  /** Go over every photo, and why. */
  survey?: string;
  /** A connection answers again: photos in the queue that may have waited for it are due. */
  retry?: string;
  /** A scrub to see through (scrub.ts). */
  scrub?: ScrubJob;
}

/** What a connection that answers again may set going at once. */
const WAITED = { in: ["connections_unavailable", "copy_wanted", "copy_missing", "copy_damaged", "copy_moving", "shards_wanted", "lock_wanted", "thumbnails"] };
/** Of these, kept for photos that lost a copy: a source that is slow to fail must not hold them up. */
const URGENT = { risk: 20, extra: 20 };
/** Copies on their way at one time. Few enough that a photo down to its last copy is not behind a backlog. */
const UNDER_WAY = 60;
/** Of files too large for one alarm, which take hours: apart, so that they do not hold up all others. */
const LARGE = { underWay: 6, extra: 2 };
const PAGE = 100;
/** A Worker may make 1,000 requests per invocation. */
const REQUESTS = 700;
const WORK_FOR_MS = 5 * 60_000;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Everything is gone over this often without being asked: rules about age, and whatever was missed. */
const SURVEY_EVERY = { byAge: DAY, else: 7 * DAY };
const WAIT = { again: 5 * 60_000, underWay: HOUR, stuck: 6 * HOUR, lost: 7 * DAY, unreachable: 6 * HOUR, large: 10 * 60_000 };

/** again: a copy that was relied on turned out not to be there; the photo is looked at anew. */
type Cleared = "removed" | "again" | "stuck" | "unreachable";

interface Survey {
  /** The last photo that was looked at. */
  after: string;
  why: string;
  seen: number;
  /** Which request this is: a newer one starts from the beginning. */
  n: number;
}

export class PlacementKeeper extends DurableObject<Env> {
  private working = false;
  /** The transfer queue was told, in this alarm, that there is something in it. */
  private nudged = false;

  async fetch(request: Request): Promise<Response> {
    // Whose it was has ended (ended.ts). A call that comes late begins anew, and finds no tenant.
    if (request.method === "DELETE") {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return Response.json({ data: null });
    }
    const { tenantId, survey, retry, scrub } = (await request.json()) as Wake & { tenantId: string };
    await this.ctx.storage.put("tenant", tenantId);
    if (survey) {
      const n = ((await this.ctx.storage.get<number>("surveys")) ?? 0) + 1;
      await this.ctx.storage.put("surveys", n);
      await this.ctx.storage.put("survey", { after: "", why: survey, seen: 0, n } satisfies Survey);
    }
    if (retry) await this.ctx.storage.put("retry", retry);
    if (scrub) await this.ctx.storage.put(`scrub:${scrub.runId}`, scrub);
    await this.ctx.storage.put("woken", true);
    // A running alarm looks again before it ends.
    if (!this.working) await this.ctx.storage.setAlarm(Date.now());
    return Response.json({ data: null });
  }

  async alarm(): Promise<void> {
    const tenantId = await this.ctx.storage.get<string>("tenant");
    const ctx = tenantId ? await contextForTenant(this.env, tenantId, "alarm:placement-keeper") : null;
    if (!ctx) return this.ctx.storage.deleteAll();
    this.working = true;
    this.nudged = false;
    let more = false;
    try {
      await this.ctx.storage.delete("woken");
      more = await this.work(ctx);
    } finally {
      this.working = false;
    }
    const now = Date.now();
    const next = [(await this.ctx.storage.get<number>("surveyAt")) ?? now + DAY];
    if (more || (await this.ctx.storage.get("woken"))) next.push(now);
    else {
      const s = indexScope(this.env, ctx);
      const [due] = await s.select<{ not_before: number }>("photos_repair", {}, { columns: ["not_before"], orderBy: [["not_before", "asc"]], limit: 1 });
      // While the transfer queue is full it says when there is room; a minute is for when it cannot.
      if (due) next.push(Math.max(due.not_before, now + 60_000));
      const trash = await trashDueAt(this.env, ctx, await layoutOf(this.env, ctx));
      if (trash !== null) next.push(Math.max(trash, now + 60_000));
      const count = await this.ctx.storage.get<number>("recountAt");
      if (count !== undefined) next.push(Math.max(count, now + 60_000));
    }
    await this.ctx.storage.setAlarm(Math.max(now, Math.min(...next)));
  }

  /** A page of a scrub, if there is one to see through. It takes most of what one alarm may do, so it has every other one. */
  private async scrub(ctx: TenantContext): Promise<boolean> {
    const [job] = [...(await this.ctx.storage.list<ScrubJob>({ prefix: "scrub:" })).values()];
    const turn = (await this.ctx.storage.get<boolean>("scrubbed")) !== true;
    await this.ctx.storage.put("scrubbed", job !== undefined && turn);
    if (!job || !turn) return false;
    const { after, counts } = await scrubPage(this.env, ctx, job);
    if (after === null) {
      await this.ctx.storage.delete(`scrub:${job.runId}`);
      // What it found to be gone takes no room.
      await this.ctx.storage.put("recountAt", 0);
    }
    else await this.ctx.storage.put(`scrub:${job.runId}`, { ...job, after, counts });
    return true;
  }

  /** True when there is more to do at once. */
  private async work(ctx: TenantContext): Promise<boolean> {
    if (await this.scrub(ctx)) return true;
    const scrubs = (await this.ctx.storage.list({ prefix: "scrub:" })).size > 0;
    const s = indexScope(this.env, ctx);
    const layout = await layoutOf(this.env, ctx);
    const until = Date.now() + WORK_FOR_MS;
    const budget = { left: REQUESTS };

    const retry = await this.ctx.storage.get<string>("retry");
    if (retry) {
      await s.update("photos_repair", { reason: WAITED }, { not_before: 0 });
      await this.ctx.storage.delete("retry");
    }
    const surveyAt = await this.ctx.storage.get<number>("surveyAt");
    if ((surveyAt === undefined || surveyAt <= Date.now()) && !(await this.ctx.storage.get("survey"))) {
      await this.ctx.storage.put("survey", { after: "", why: "regular", seen: 0, n: (await this.ctx.storage.get<number>("surveys")) ?? 0 } satisfies Survey);
    }

    // What is urgent does not wait for the survey to end, nor the survey for a full queue.
    for (;;) {
      const mended = await this.mend(ctx, layout, budget);
      const survey = await this.ctx.storage.get<Survey>("survey");
      if (survey) await this.page(ctx, layout, survey, budget);
      // Everything has its copies before any is moved for the sake of order.
      const moving = !survey && mended !== "more" && (await rebalanceStep(this.env, ctx, layout));
      const trash = await trashStep(this.env, ctx, layout);
      budget.left -= (moving ? 12 : 1) + 4 + 9 * trash.did;
      // After its last page too: that page may have put photos in the queue.
      if (!survey && mended !== "more" && !moving && !trash.more) {
        await this.drained(ctx);
        await this.recount(ctx, layout);
        return scrubs;
      }
      if (budget.left <= 0 || Date.now() > until) return true;
    }
  }

  /** One page of the survey. */
  private async page(ctx: TenantContext, layout: Layout, survey: Survey, budget: { left: number }): Promise<void> {
    const s = indexScope(this.env, ctx);
    const now = Date.now();
    const assets = await assetPage(s, survey.after, PAGE);
    if (assets.length) await note(s, await look(this.env, ctx, layout, assets, now), now, { fresh: true });
    budget.left -= 8;
    // Something changed again meanwhile: that survey goes from the start.
    if ((await this.ctx.storage.get<Survey>("survey"))?.n !== survey.n) return;
    if (assets.length === PAGE) return this.ctx.storage.put("survey", { ...survey, after: assets.at(-1)!.id, seen: survey.seen + assets.length });
    const byAge = [...layout.policies.values()].some((p) => p.rules.some((r) => r.match.age_gt_days !== undefined));
    await this.ctx.storage.put("recountAt", 0);
    await this.ctx.storage.delete("survey");
    await this.ctx.storage.put("surveyAt", now + (byAge ? SURVEY_EVERY.byAge : SURVEY_EVERY.else));
  }

  /**
   * The ledger's count of what is used, put right from the rows after every
   * survey: a call that was lost would otherwise count for ever, and a workspace
   * older than the ledger's rules begins with a count that left thumbnails out.
   * Files known to be gone take no room. While files are being written the count
   * is not taken, and is tried again.
   */
  private async recount(ctx: TenantContext, layout: Layout): Promise<void> {
    const at = await this.ctx.storage.get<number>("recountAt");
    if (!this.env.POOL_LEDGER || at === undefined || at > Date.now()) return;
    const ledger = ledgerFor(this.env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL);
    const before = new Map((await ledger.call<ConnectionUsage[]>({ op: "all" })).map((u) => [u.connectionId, u]));
    const rows = await bytesByConnection(this.env, ctx);
    let all = true;
    let freed = false;
    for (const c of layout.conns) {
      const u = before.get(c.id);
      const { taken } = await ledger.call<{ taken: boolean }>({ op: "recount", connectionId: c.id, usedBytes: rows.get(c.id) ?? 0, changes: u?.changes ?? 0 });
      all &&= taken;
      if (taken && u && (await ledger.call<ConnectionUsage>({ op: "usage", connectionId: c.id })).usedBytes < u.usedBytes) freed = true;
    }
    if (freed) await indexScope(this.env, ctx).update("photos_repair", { reason: "connections_full" }, { not_before: 0 });
    if (all) await this.ctx.storage.delete("recountAt");
    else await this.ctx.storage.put("recountAt", Date.now() + WAIT.again);
  }

  /** Takes the most urgent photos that are due. `more` when there are others it can go on with. */
  private async mend(ctx: TenantContext, layout: Layout, budget: { left: number }): Promise<"more" | "done"> {
    const [s, c] = [indexScope(this.env, ctx), controlScope(this.env, ctx)];
    const now = Date.now();
    const [going, big] = await Promise.all([
      c.select<{ id: string; asset_id: string }>("storage_transfer", { asset_id: { not: null }, state: { in: ["queued", "running"] } }, { columns: ["id", "asset_id"], limit: 1000 }),
      c.select<{ transfer_id: string }>("storage_transfer_file", { size_bytes: { gt: TransferQueue.largeFrom }, finished_at: null }, { columns: ["transfer_id"], limit: 1000 }),
    ]);
    const underWay = new Set(going.map((t) => t.asset_id));
    const slow = new Set(big.map((t) => t.transfer_id));
    let large = going.filter((t) => slow.has(t.id)).length;
    const others = new Set(going.filter((t) => !slow.has(t.id)).map((t) => t.asset_id)).size;
    // Asked for before we were cut off, perhaps, and the queue never told.
    if (underWay.size && !this.nudged) await wakeTransfers(this.env, ctx.tenantId);
    this.nudged = true;
    const urgent = others >= UNDER_WAY;
    const room = UNDER_WAY + (urgent ? URGENT.extra : 0) - others;
    if (room <= 0) return "done";
    const queued = await s.select<{ asset_id: string }>("photos_repair", { not_before: { lte: now }, ...(urgent ? { risk: { lt: URGENT.risk } } : {}) }, { columns: ["asset_id"], orderBy: [["risk", "asc"], ["asset_id", "asc"]], limit: room + underWay.size });
    budget.left -= 4;
    const ids = queued.map((q) => q.asset_id).filter((id) => !underWay.has(id)).slice(0, room);
    if (ids.length === 0) return "done";
    const rows = await s.select<AssetRow>("photos_asset", { id: { in: ids } }, { columns: ASSET_COLUMNS });
    const looks = new Map((await look(this.env, ctx, layout, rows, now)).map((l) => [l.asset.id, l]));
    await note(s, [...looks.values()], now, { gone: ids.filter((id) => !looks.has(id)) });
    budget.left -= 6;

    const wanted: NewTransfer[] = [];
    const wait = new Map<number, string[]>();
    const later = (id: string, ms: number) => wait.set(ms, [...(wait.get(ms) ?? []), id]);
    let more = ids.length === room;
    for (const id of ids) {
      const l = looks.get(id);
      if (!l || !reasonOf(l)) continue;
      if (budget.left <= 0) {
        more = true;
        break;
      }
      // What was deleted or written over at a provider that had it locked is there still.
      let back = false;
      for (const c of l.original.copies.filter((x) => (x.state === "missing" || x.state === "suspect") && (x.locked_until ?? 0) > now)) {
        budget.left -= 12;
        if (!(await recoverLocked(this.env, ctx, c, `keeper_${id}`, now))) continue;
        await healed(this.env, ctx, c.id);
        back = true;
      }
      if (back) {
        more = true;
        continue;
      }
      await dropMoves(this.env, ctx, layout, l);
      let locked: "done" | "unreachable" | null = null;
      if (l.lock) {
        budget.left -= 10;
        locked = await lockCopy(this.env, ctx, layout, l.lock, `keeper_${id}`, now);
      }
      const asked = this.copies(layout, l);
      if (asked.length) {
        const slowOnes = asked.filter((a) => a.sizeBytes > TransferQueue.largeFrom).length;
        if (slowOnes && large >= LARGE.underWay + (l.original.e.held <= 1 ? LARGE.extra : 0)) {
          // Not asked for after all: the room that copies() took for them is there still.
          for (const x of asked) layout.conns.find((k) => k.id === x.to)!.usedBytes -= x.sizeBytes;
          later(id, WAIT.large);
          continue;
        }
        large += slowOnes;
        wanted.push(...asked);
        // They are looked at again when the copies are made; this is for when nobody says so.
        later(id, WAIT.underWay);
        continue;
      }
      // Nothing to copy from until a connection answers, which starts it again.
      if ([l.original, ...l.made].some((i) => makeable(i).length && this.silent(layout, i))) {
        later(id, WAIT.unreachable);
        continue;
      }
      if (l.remake && makeable(l.original).length === 0) await this.remake(ctx, l, now);
      const outcome = await this.clear(ctx, layout, l, budget);
      if (locked === "done") {
        more = true;
        continue;
      }
      if (locked === "unreachable" && outcome !== "removed") {
        later(id, WAIT.unreachable);
        continue;
      }
      // Something was done for it, so there may be more to do, or it can leave the queue.
      if (outcome === "removed") more = true;
      else later(id, outcome === "stuck" ? (l.original.e.state === "lost" ? WAIT.lost : WAIT.stuck) : WAIT[outcome]);
    }
    for (const [ms, held] of wait) await s.update("photos_repair", { asset_id: { in: held }, updated_at: { lte: now } }, { not_before: now + ms });
    if (wanted.length) {
      await enqueue(this.env, ctx, wanted, "placement");
      budget.left -= 3;
    }
    return more ? "more" : "done";
  }

  /** Copies that others can be made from; not one that is paused, which its owner wants left alone. */
  private sources(layout: Layout, i: Item): CopyRow[] {
    const usable = new Set(layout.conns.filter((c) => c.state !== "paused").map((c) => c.id));
    return i.copies.filter((r) => r.state === "ok" && usable.has(r.connection_id));
  }

  /** There are copies to copy from, and none of them is on a connection that answers. */
  private silent(layout: Layout, i: Item): boolean {
    const from = this.sources(layout, i);
    return from.length > 0 && from.every((r) => layout.conns.find((c) => c.id === r.connection_id)!.breaker === "open");
  }

  /** The copies to ask for now: the photo's own first, and what was made from it once those are there. */
  private copies(layout: Layout, l: Look): NewTransfer[] {
    const at = new Map(layout.conns.map((c) => [c.id, c]));
    const sourceOf = (i: Item): CopyRow | undefined => this.sources(layout, i).filter((r) => at.get(r.connection_id)!.breaker !== "open").sort((a, b) => (at.get(a.connection_id)!.latencyMs ?? 1e9) - (at.get(b.connection_id)!.latencyMs ?? 1e9))[0];
    const { asset, original } = l;
    const hurt = original.copies.some((c) => c.state === "missing" || c.state === "suspect");
    const of = (i: Item, name: string, priority: number): NewTransfer[] => {
      const from = sourceOf(i);
      if (!from) return [];
      return makeable(i).map((m) => {
        // The next photo in this round is placed with this one already counted.
        at.get(m.target!)!.usedBytes += from.size_bytes;
        // A name nobody has: nothing is written over, and a file still waiting to be deleted takes nothing with it.
        const unique = crypto.randomUUID().slice(0, 8);
        return {
          kind: hurt || !l.original.copies.some((c) => c.state === "ok" && at.get(c.connection_id)?.state === "draining") ? ("repair" as const) : ("drain" as const), priority, from: from.connection_id, to: m.target!, ref: from.path, name, targetName: name.replace(/(\.[a-z0-9]+)?$/, (ext) => `-${unique}${ext}`), sizeBytes: from.size_bytes,
          copy: { assetId: l.asset.id, derivativeId: i.derivative?.id ?? null, replaces: m.replaces, checksumSha1: l.asset.checksum_sha1 },
        };
      });
    };
    const d = new Date(asset.taken_at);
    const name = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${asset.id}${extensionOf(asset.mime) || ".pxe"}`;
    if (makeable(original).length || l.shards?.plan.missing.some((m) => m.target)) {
      // Without a whole copy left to copy from, it is put together from its shards; and those are made from whatever there is.
      const pieces = this.pieces(layout, l, name, hurt);
      if (pieces.length) return pieces;
      return of(original, name, hurt ? (original.e.held <= 1 ? 4 : 5) : 8);
    }
    const moves = unmade(l);
    // The next copy, before the one it is instead of goes.
    if (moves.length) return of({ ...original, e: { ...original.e, missing: moves.map((m) => ({ target: m.to, replaces: null, spilled: false, reason: null })) } }, name, 9).map((t) => ({ ...t, kind: "rebalance" as const }));
    return l.made.flatMap((m) => of(m, `.photos/${asset.id}/${m.derivative!.kind}${m.derivative!.mime === "video/mp4" ? ".mp4" : m.derivative!.mime === "image/webp" ? ".webp" : ".pxe"}`, 9));
  }

  /** What is to be made of a photo's shards, or from them. */
  private pieces(layout: Layout, l: Look, name: string, hurt: boolean): NewTransfer[] {
    const { asset, original, shards } = l;
    if (!shards) return [];
    const usable = new Map(layout.conns.filter((c) => c.state !== "paused" && c.breaker !== "open").map((c) => [c.id, c]));
    const whole = original.copies.find((c) => c.state === "ok" && usable.has(c.connection_id));
    const readable = shards.rows.filter((r) => r.state === "ok" && usable.has(r.connection_id));
    const enough = shards.cut !== null && new Set(readable.map((r) => r.shard_index)).size >= shards.k;
    const from = whole ?? (enough ? readable[0] : undefined);
    if (!from) return [];
    const unique = () => crypto.randomUUID().slice(0, 8);
    const base = { from: from.connection_id, ref: from.path, copy: { assetId: asset.id, derivativeId: null, checksumSha1: asset.checksum_sha1 } };
    const make = (target: string, index: number | null, targetName: string, sizeBytes: number, replaces: string | null, kind: NewTransfer["kind"], priority: number): NewTransfer => {
      usable.get(target)!.usedBytes += sizeBytes;
      return { kind, priority, from: base.from, ref: base.ref, to: target, name: targetName, targetName, sizeBytes, copy: { ...base.copy, replaces }, shard: { index, k: shards.k, m: shards.m } };
    };
    // A whole copy from a whole copy is a plain copy, and is made as any other.
    if (makeable(original).length) return whole ? [] : makeable(original).map((m) => make(m.target!, null, name.replace(/(\.[a-z0-9]+)?$/, (ext) => `-${unique()}${ext}`), asset.size_bytes, m.replaces, "repair", 4));
    const bad = hurt || shards.rows.some((r) => r.state === "missing" || r.state === "suspect");
    const leaving = shards.rows.some((r) => usable.get(r.connection_id)?.state === "draining");
    const wanted = shards.plan.missing.filter((m) => m.target);
    // The first one finds out what all of them are to be, so it goes alone.
    return (shards.cut ? wanted : wanted.slice(0, 1)).map((m) => make(m.target!, m.index, `.photos/shards/${asset.id}/${m.index + 1}of${shards.k + shards.m}-${unique()}`, shardBytes({ k: shards.k, sizeBytes: asset.size_bytes }), m.replaces, leaving && !bad ? "drain" : "repair", bad ? (original.e.state === "last_copy" ? 4 : 5) : 8));
  }

  /** Emptied connections, said once each. */
  private async drained(ctx: TenantContext): Promise<void> {
    const c = controlScope(this.env, ctx);
    for (const d of await c.select<{ connection_id: string }>("storage_drain", { finished_at: null }, { columns: ["connection_id"] })) {
      if ((await indexScope(this.env, ctx).count("photos_replica", { connection_id: d.connection_id, state: { in: ["ok", "suspect", "missing", "pending", "draining"] } })) > 0) continue;
      if ((await indexScope(this.env, ctx).count("photos_shard", { connection_id: d.connection_id, state: { not: "trashed" } })) > 0) continue;
      if ((await c.update("storage_drain", { connection_id: d.connection_id, finished_at: null }, { finished_at: Date.now() })) === 0) continue;
      const row = await c.first<{ id: string; label: string; provider: string }>("storage_connection", { id: d.connection_id, state: "draining" });
      if (row) await audit(this.env, ctx, "storage.connection.drained", row, `Storage connection "${row.label}" holds no photos any more and can be removed`);
    }
  }

  /** Removes what is too much, one copy at a time and each with a new look at the others. */
  private async clear(ctx: TenantContext, layout: Layout, l: Look, budget: { left: number }): Promise<Cleared> {
    const now = Date.now();
    let outcome: Cleared = "stuck";
    let silent = false;
    // What was made from a photo goes with the copy it is beside, before it.
    for (const i of [...l.made, l.original]) {
      const ids = new Set(removable(i, i.derivative ? [] : l.moves).map((x) => x.copyId));
      const go = [...i.leaving, ...i.copies.filter((c) => ids.has(c.id))];
      for (const row of go) {
        budget.left -= 25;
        // One made file is as good as another, and can be made again: any one left will do.
        const by = i.derivative ? { groups: [], spread: null } : { groups: i.groups, spread: i.spread, ...(l.shards?.wanted && !l.shards.unfit ? { shards: { alone: l.shards.alone } } : {}) };
        const r = await removeCopy(this.env, ctx, layout, row, row.size_bytes, by, `keeper_${l.asset.id}`, now);
        if (!r.done && r.why === "copies_missing") return "again";
        if (!r.done) {
          // Another of its copies may be on a connection that does answer.
          if (r.why === "unreachable") silent = true;
          continue;
        }
        outcome = "removed";
        if (row.state !== "ok") await healed(this.env, ctx, row.id);
        const move = l.moves.find((m) => m.replicaId === row.id);
        if (move) await movedOne(this.env, ctx, move.rebalanceId, row);
      }
    }
    if (l.shards) {
      const { shards } = l;
      let gone = 0;
      const go = [...shards.rows.filter(goingShard), ...shards.extra];
      for (const row of go) {
        budget.left -= 15;
        const whole = () => wholeStand(this.env, ctx, layout, l.asset.id, l.asset.size_bytes, { groups: l.original.groups, spread: l.original.spread }, `keeper_${l.asset.id}`, now);
        const r = await removeShard(this.env, ctx, layout, row, { kept: shards.wanted && !shards.unfit, whole, last: !shards.wanted && gone === shards.rows.length - 1 }, `keeper_${l.asset.id}`, now);
        if (!r.done && r.why === "copies_missing") return "again";
        if (!r.done) {
          silent = true;
          continue;
        }
        gone++;
        outcome = "removed";
        if (row.state !== "ok") await healed(this.env, ctx, row.id);
      }
    }
    return silent && outcome !== "removed" ? "unreachable" : outcome;
  }

  /** No copy is left of a thumbnail or a clip: the pipeline makes them again, from the photo. photos-worker's daily sweep starts it. */
  private async remake(ctx: TenantContext, l: Look, now: number): Promise<void> {
    const s = indexScope(this.env, ctx);
    await s.atomically([
      s.upsertStatement("photos_job", ["asset_id", "kind"], { asset_id: l.asset.id, kind: "pipeline", library_id: l.asset.library_id, state: "failed", attempts: 0, reason: "thumbnail_lost", updated_at: now }),
      s.updateStatement("photos_asset", { id: l.asset.id }, { pipeline_state: "pending" }),
    ]);
  }
}

/** Sets a tenant's keeper going. What it has to do is in the database, so a call that fails is made up for by its next look. */
export async function wakeKeeper(env: Env, tenantId: string, wake: Wake = {}): Promise<void> {
  if (!env.PLACEMENT_KEEPER) return;
  await env.PLACEMENT_KEEPER.get(env.PLACEMENT_KEEPER.idFromName(tenantId))
    .fetch("https://placement-keeper.internal/", { method: "POST", body: JSON.stringify({ tenantId, ...wake }) })
    .catch((err: unknown) => console.warn(JSON.stringify({ level: "warn", msg: "storage.keeper_not_woken", tenantId, survey: wake.survey ?? null, error: err instanceof Error ? err.name : "unknown" })));
}

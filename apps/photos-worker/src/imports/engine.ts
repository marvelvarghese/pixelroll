import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { ImportKind, ImportProblem } from "@saas/contracts/photos-imports";
import { contextForTenant, encryptedOf, importCounts, indexScope, listTenantIds, viewerOf, type IndexScope } from "@saas/photos-db";
import type { AssetRow } from "../assets.js";
import type { Env } from "../env.js";
import { emit } from "../events.js";
import type { Opened } from "../open.js";
import { PIPELINE } from "../pipeline.js";
import { askKeeper } from "../placement.js";
import { mayErase, move } from "../trash.js";
import { folder } from "./folder.js";
import { immich } from "./immich.js";
import { Halt, SourceError, type Cursor, type ImportRow, type Job, type Outcome, type Source } from "./job.js";
import { forgetKey } from "./keys.js";
import { fillSets } from "./sets.js";
import { endSelection, picker } from "./picker.js";
import { takeout } from "./takeout.js";

// The import Workflow (import design §1; PXM-1). Everything about an import is
// in its rows, so a Workflow instance only says "go on": it does a bounded piece
// of work in each step, and after a few of them hands over to a fresh instance,
// because one instance may make only so many requests. It can be stopped at any
// point and started again; a piece that ran twice changes nothing the second time.
//
//   find   what there is, a page at a time, as items
//   take   the items, some at a time
//   sets   the albums and tags they were in
//   undo   what was added goes into the trash

export interface ImportParams {
  tenantId: string;
  importId: string;
  run: number;
  leg: number;
}

const SOURCES: Partial<Record<ImportKind, Source>> = { folder, immich, takeout, picker };

/** Steps of work in one instance: at some 700 requests each, well under the 10,000 it may make. */
const STEPS = 12;
/** A person's own uploads are processed by the same pipeline: an import never puts more than this in front of them. */
const BACKLOG = 200;
const BACKLOG_WAIT_MS = 20_000;
const HOUR = 60 * 60_000;
/** Waits in a row without anything done: about two days. */
const WAITS = 50;
const UNDO = 200;
/** One that said nothing for this long has lost its Workflow. */
const LOST_MS = 3 * HOUR;

const AFTER: Record<string, string> = { find: "take", take: "sets" };

const waitFor = (waits: number): number => Math.min(HOUR, 30_000 * 2 ** Math.min(waits, 7));

export type Advance = { end: true } | { end: false; waitMs: number };
const END: Advance = { end: true };

/** Does the next piece of an import. */
export async function advance(env: Env, p: Pick<ImportParams, "tenantId" | "importId" | "run">, now = Date.now()): Promise<Advance> {
  const all = await contextForTenant(env, p.tenantId, "workflow:import");
  const row = all && (await indexScope(env, all).first<ImportRow>("photos_import", { id: p.importId, run: p.run }));
  const ctx = row && (await contextForTenant(env, p.tenantId, row.user_id));
  if (!row || !ctx || (row.state !== "running" && row.state !== "undoing")) return END;
  const s = indexScope(env, ctx);
  const o: Opened = { env, ctx, s, viewer: await viewerOf(env, ctx), requestId: `import_${row.id}_${now.toString(36)}` };
  const j: Job = { o, row, cursor: JSON.parse(row.cursor) as Cursor };
  // Only while it is still this run's: one that was cancelled a moment ago stays so.
  const save = (patch: Record<string, string | number | null>) => s.update("photos_import", { id: row.id, run: row.run, state: row.state }, { cursor: JSON.stringify(j.cursor), updated_at: Date.now(), ...patch });
  const stop = async (problem: ImportProblem) => {
    await save({ state: "failed", problem, finished_at: Date.now() });
    // There is no going on with it.
    if (problem === "selection_expired") await forgetKey(env, ctx, row, o.requestId);
    return END;
  };

  if (row.state === "undoing") return undo(j, save);
  const source = SOURCES[row.kind];
  if (!source) return stop("internal_error");
  if (!["owner", "editor"].includes(o.viewer.libraries.get(row.library_id) ?? "")) return stop("library_forbidden");
  // What comes to an encrypted library is encrypted in its owner's app, and an import cannot do that. Asked each time: it may have become one.
  if ((await encryptedOf(env, ctx, [row.library_id])).size) return stop("encryption_required");
  let out: Outcome;
  if (row.phase === "sets") out = await fillSets(j);
  else {
    const work = await source(j);
    if (work === "unknown" || work === "connection_paused") out = { next: "wait", ms: 0, ...(work === "unknown" ? {} : { problem: work }) };
    else if (typeof work === "string") return stop(work);
    else if (row.phase === "find") out = await work.find().catch(silent);
    else if (await busy(s, row.library_id, now)) out = { next: "wait", ms: BACKLOG_WAIT_MS, progress: true };
    else {
      out = await work.take().catch((err: unknown) => {
        if (err instanceof Halt) return err.outcome;
        throw err;
      });
      // Their copies are looked after once for all of them.
      await askKeeper(env, ctx, o.requestId);
    }
  }

  if (out.next === "stop") return stop(out.problem);
  if (out.next === "wait") {
    const waits = out.progress ? 0 : row.waits + 1;
    if (waits > WAITS) return stop(out.problem ?? "internal_error");
    await save({ waits, problem: out.problem ?? null });
    return { end: false, waitMs: out.ms || waitFor(waits) };
  }
  const after = AFTER[row.phase];
  if (out.next === "more" || after) {
    await save({ waits: 0, problem: null, ...(out.next === "done" ? { phase: after!, cursor: JSON.stringify({ other: j.cursor.other ?? 0 }) } : {}) });
    return { end: false, waitMs: 0 };
  }
  if ((await save({ state: "done", waits: 0, problem: null, finished_at: Date.now() })) > 0) {
    const n = await importCounts(env, ctx, row.id);
    await emit(env, ctx, "photos.import.completed", { kind: "photos_import", id: row.id }, { importId: row.id, libraryId: row.library_id, kind: row.kind, added: n.added ?? 0, duplicate: n.duplicate ?? 0, skipped: n.skipped ?? 0, failed: n.failed ?? 0 }, o.requestId);
    if (row.kind === "picker") await endSelection(j);
    await forgetKey(env, ctx, row, o.requestId);
  }
  return END;
}

/** A source that failed while it was looked through. */
function silent(err: unknown): Outcome {
  if (!(err instanceof SourceError)) throw err;
  if (err.code === "unavailable") return { next: "wait", ms: 0, problem: "source_unavailable" };
  return { next: "stop", problem: err.code === "refused" ? "source_refused" : "source_unavailable" };
}

async function busy(s: IndexScope, libraryId: string, now: number): Promise<boolean> {
  return (await s.count("photos_job", { library_id: libraryId, kind: PIPELINE, state: { in: ["pending", "running"] }, updated_at: { gt: now - HOUR } })) >= BACKLOG;
}

/** Puts what the import added in the trash: from there it can be taken back, or is deleted in 30 days. No file on the person's storage is touched. */
async function undo(j: Job, save: (patch: Record<string, string | number | null>) => Promise<number>): Promise<Advance> {
  const { o, row } = j;
  const { s } = o;
  const items = await s.select<{ ref: string; asset_id: string }>("photos_import_item", { import_id: row.id, state: "added" }, { columns: ["ref", "asset_id"], orderBy: [["ref", "asc"]], limit: UNDO });
  if (items.length === 0) {
    await save({ state: "undone", waits: 0, problem: null, finished_at: Date.now() });
    await forgetKey(o.env, o.ctx, row, o.requestId);
    return END;
  }
  const rows = await s.select<AssetRow>("photos_asset", { id: { in: items.map((i) => i.asset_id) }, trashed_at: null });
  await move(o, rows.filter((r) => mayErase(o, r)), true);
  await s.update("photos_import_item", { import_id: row.id, state: "added", ref: { in: items.map((i) => i.ref) } }, { state: "undone", updated_at: Date.now() });
  await save({ waits: 0, problem: null });
  return { end: false, waitMs: 0 };
}

const idOf = (p: ImportParams) => `${p.importId}-${p.run}-${p.leg}`;

/** Starts an instance; one that is there already is as good. */
export async function startImport(env: Env, p: ImportParams): Promise<void> {
  if (!env.IMPORTS) throw new Error("IMPORTS is not bound");
  try {
    await env.IMPORTS.create({ id: idOf(p), params: p });
  } catch (err) {
    const there = await env.IMPORTS.get(idOf(p)).then(() => true, () => false);
    if (!there) throw err;
  }
}

/** Something is wrong that waiting does not cure. The import can be resumed. */
export async function giveUp(env: Env, p: ImportParams): Promise<void> {
  const ctx = await contextForTenant(env, p.tenantId, "workflow:import");
  if (ctx) await indexScope(env, ctx).update("photos_import", { id: p.importId, run: p.run, state: { in: ["running", "undoing"] } }, { state: "failed", problem: "internal_error", updated_at: Date.now(), finished_at: Date.now() });
}

const RETRY = { retries: { limit: 6, delay: "20 seconds", backoff: "exponential" }, timeout: "30 minutes" } as const;

export class ImportWorkflow extends WorkflowEntrypoint<Env, ImportParams> {
  async run(event: WorkflowEvent<ImportParams>, step: WorkflowStep) {
    const p = event.payload;
    try {
      for (let i = 1; i <= STEPS; i++) {
        const r = await step.do(`work ${i}`, RETRY, () => advance(this.env, p));
        if (r.end) return { importId: p.importId, ended: true };
        if (r.waitMs) await step.sleep(`wait ${i}`, r.waitMs);
      }
      await step.do("hand over", RETRY, () => startImport(this.env, { ...p, leg: p.leg + 1 }));
      return { importId: p.importId, ended: false };
    } catch (err) {
      await step.do("give up", RETRY, () => giveUp(this.env, p));
      throw err;
    }
  }
}

/** A key is kept this long for an import that stopped and may be resumed. */
const KEY_MS = 30 * 24 * HOUR;

/** Once a day: imports whose Workflow was lost are taken up again, and keys nobody needs are erased. */
export async function sweepImports(env: Env, now = Date.now()): Promise<number> {
  if (!env.IMPORTS) return 0;
  let started = 0;
  for (const tenantId of await listTenantIds(env)) {
    const ctx = await contextForTenant(env, tenantId, "cron:imports");
    if (!ctx) continue;
    const s = indexScope(env, ctx);
    for (const r of await s.select<ImportRow>("photos_import", { state: { in: ["running", "undoing"] }, updated_at: { lt: now - LOST_MS } }, { limit: 50 })) {
      if ((await s.update("photos_import", { id: r.id, run: r.run, state: r.state }, { run: r.run + 1, updated_at: now })) === 0) continue;
      await startImport(env, { tenantId, importId: r.id, run: r.run + 1, leg: 1 });
      started++;
    }
    for (const r of await s.select<ImportRow>("photos_import", { credential_ref: { not: null }, state: { in: ["done", "undone", "failed", "cancelled"] } }, { limit: 50, orderBy: [["updated_at", "asc"]] })) {
      if (r.state === "done" || r.state === "undone" || r.updated_at < now - KEY_MS) await forgetKey(env, ctx, r, `sweep_${r.id}`);
    }
  }
  return started;
}

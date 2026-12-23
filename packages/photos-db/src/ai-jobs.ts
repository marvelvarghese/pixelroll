import { indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

// The AI job queue of one tenant (ai-integrations design §4, PXI-3). A class of
// its own because it takes and fills rows in bulk, which the general scope does
// not do. The same rule holds: every statement carries the tenant of a context
// that only resolve.ts can make.

export interface AiJobRow {
  library_id: string;
  asset_id: string;
  task: string;
  attempts: number;
  priority: number;
}

export type AiTaskCounts = { task: string; state: string; n: number };

/** A job whose worker vanished is taken again after this. */
const STALE_MS = 20 * 60 * 1000;
/** Photos a model may be shown: in the timeline or archive, not in the trash, hidden or locked. */
export const SHOWABLE = "a.kind IN ('image', 'live', 'raw') AND a.trashed_at IS NULL AND a.visibility IN ('timeline', 'archive')";

export class AiJobs {
  constructor(
    private readonly db: D1Database,
    private readonly ctx: TenantContext,
  ) {}

  private bind(sql: string, ...params: (string | number | null)[]): D1PreparedStatement {
    return this.db.prepare(sql).bind(this.ctx.tenantId, ...params);
  }

  /** Queues tasks for one photo, unless it already has them. */
  async add(libraryId: string, assetId: string, tasks: string[], now: number): Promise<void> {
    if (tasks.length === 0) return;
    await this.db.batch(
      tasks.map((t) =>
        this.bind(
          "INSERT INTO photos_ai_job (tenant_id, library_id, asset_id, task, priority, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5) ON CONFLICT DO NOTHING",
          libraryId,
          assetId,
          t,
          now,
        ),
      ),
    );
  }

  /**
   * Queues a task for the photos of a library: those no listed model has done
   * (`missing`), or all of them. Photos being worked on are left alone. Returns
   * how many were queued.
   */
  async backfill(libraryId: string, task: string, scope: "missing" | "all", modelIds: string[], now: number): Promise<number> {
    const redo =
      scope === "all"
        ? "photos_ai_job.state <> 'running'"
        : "(photos_ai_job.state IN ('failed', 'skipped') OR (photos_ai_job.state = 'done' AND photos_ai_job.model_id NOT IN (SELECT value FROM json_each(?5))))";
    const res = await this.bind(
      `INSERT INTO photos_ai_job (tenant_id, library_id, asset_id, task, priority, created_at, updated_at)
       SELECT a.tenant_id, a.library_id, a.id, ?3, 5, ?4, ?4 FROM photos_asset a
       WHERE a.tenant_id = ?1 AND a.library_id = ?2 AND ${SHOWABLE} AND json_valid(?5)
       ON CONFLICT (tenant_id, asset_id, task) DO UPDATE SET state = 'queued', attempts = 0, not_before = 0, error = NULL, priority = 5, updated_at = ?4
       WHERE ${redo}`,
      libraryId,
      task,
      now,
      JSON.stringify(modelIds),
    ).run();
    return res.meta.changes ?? 0;
  }

  /** Takes up to `limit` jobs that are due, new photos first. */
  async take(limit: number, now: number): Promise<AiJobRow[]> {
    const res = await this.bind(
      `UPDATE photos_ai_job SET state = 'running', attempts = attempts + 1, updated_at = ?3
       WHERE tenant_id = ?1 AND rowid IN (
         SELECT rowid FROM photos_ai_job
         WHERE tenant_id = ?1 AND ((state = 'queued' AND not_before <= ?3) OR (state = 'running' AND updated_at < ?4))
         ORDER BY priority, created_at, asset_id LIMIT ?2)
       RETURNING library_id, asset_id, task, attempts, priority`,
      limit,
      now,
      now - STALE_MS,
    ).all<AiJobRow>();
    return res.results;
  }

  /** When the next waiting job is due; null when none waits. */
  async nextDue(): Promise<number | null> {
    const row = await this.bind("SELECT min(not_before) AS t FROM photos_ai_job WHERE tenant_id = ?1 AND state = 'queued'").first<{ t: number | null }>();
    return row?.t ?? null;
  }

  settleStatement(j: AiJobRow, v: { state: "done" | "failed" | "skipped"; modelId?: string; error?: string }, now: number): D1PreparedStatement {
    return this.bind(
      "UPDATE photos_ai_job SET state = ?4, model_id = ?5, error = ?6, updated_at = ?7 WHERE tenant_id = ?1 AND asset_id = ?2 AND task = ?3",
      j.asset_id,
      j.task,
      v.state,
      v.modelId ?? null,
      v.error ?? null,
      now,
    );
  }

  /** Puts a job back for later. `counted` false when nothing was tried, so it is not one of its attempts. */
  async defer(j: AiJobRow, until: number, counted: boolean, error: string, now: number): Promise<void> {
    await this.bind(
      "UPDATE photos_ai_job SET state = 'queued', not_before = ?4, attempts = max(0, attempts - ?5), error = ?6, updated_at = ?7 WHERE tenant_id = ?1 AND asset_id = ?2 AND task = ?3",
      j.asset_id,
      j.task,
      until,
      counted ? 0 : 1,
      error,
      now,
    ).run();
  }

  /** Waiting jobs are due now: a connection was fixed, or a cap raised. */
  async hurry(): Promise<void> {
    await this.bind("UPDATE photos_ai_job SET not_before = 0 WHERE tenant_id = ?1 AND state = 'queued' AND not_before > 0").run();
  }

  /** Forgets what waits, for tasks a library no longer runs. What was done stays. */
  async cancel(libraryId: string, tasks: string[]): Promise<void> {
    await this.bind(
      "DELETE FROM photos_ai_job WHERE tenant_id = ?1 AND library_id = ?2 AND state IN ('queued', 'running') AND task IN (SELECT value FROM json_each(?3))",
      libraryId,
      JSON.stringify(tasks),
    ).run();
  }

  async counts(libraryId: string): Promise<AiTaskCounts[]> {
    const res = await this.bind("SELECT task, state, count(*) AS n FROM photos_ai_job WHERE tenant_id = ?1 AND library_id = ?2 GROUP BY task, state", libraryId).all<AiTaskCounts>();
    return res.results;
  }
}

export function aiJobs(env: ShardEnv, ctx: TenantContext): AiJobs {
  return new AiJobs(indexDb(env, ctx.shardId), ctx);
}

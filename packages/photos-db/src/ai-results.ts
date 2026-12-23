import { newId } from "./ids.js";
import { indexDb, type ShardEnv } from "./resolve.js";
import { SHOWABLE } from "./ai-jobs.js";
import type { TenantContext } from "./scope.js";

// What models read in photos and said about them (ai-integrations design §1;
// PXI-7, PXI-8), and the search over it. A class of its own because it joins
// a full-text table, which the general scope does not do. The same rule holds:
// every statement carries the tenant of a context that only resolve.ts can make.

export interface AiHit {
  asset_id: string;
  taken_at: number;
  task: "caption" | "ocr";
  model_id: string;
  body: string;
}

export type AiModelCount = { task: "caption" | "ocr"; model_id: string; n: number; latest: number };

/** As the index holds text: lower case, no accents, one kind of width. */
export function plain(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
}

/** The words of a search; every one has to be there. */
export function searchWords(q: string): string[] {
  return [...new Set(plain(q).replace(/["\u0000]/g, " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)))].slice(0, 10);
}

/** Full-text terms and what has to be checked by hand, for words that must all be there in one of these libraries. */
export function textMatch(libraryIds: string[], words: string[]): { match: string; short: string } {
  // A trigram index cannot look up a word under three characters, so those are
  // checked on the libraries' rows instead.
  const indexed = words.filter((w) => [...w].length >= 3);
  return { match: [`scope : (${libraryIds.map((id) => `"${scopeOf(id)}"`).join(" OR ")})`, ...indexed.map((w) => `body : "${w}"`)].join(" AND "), short: JSON.stringify(words.filter((w) => !indexed.includes(w))) };
}

/** The random end of a library's id: short, and shared by no other library. */
const scopeOf = (libraryId: string): string => libraryId.slice(-12).toLowerCase();

export class AiResults {
  constructor(
    private readonly db: D1Database,
    private readonly ctx: TenantContext,
  ) {}

  private bind(sql: string, ...params: (string | number | null)[]): D1PreparedStatement {
    return this.db.prepare(sql).bind(this.ctx.tenantId, ...params);
  }

  /** Keeps one answer, in place of what the same model said before. Run them in one batch. */
  saveStatements(v: { libraryId: string; assetId: string; task: "caption" | "ocr"; modelId: string; connectionId: string; body: string; tags: string[] }, now: number): D1PreparedStatement[] {
    const id = newId("air", now);
    const same = "tenant_id = ?1 AND asset_id = ?2 AND task = ?3 AND model_id = ?4";
    return [
      this.bind(`DELETE FROM photos_ai_text WHERE rowid IN (SELECT seq FROM photos_ai_result WHERE ${same})`, v.assetId, v.task, v.modelId),
      this.bind(`DELETE FROM photos_ai_result WHERE ${same}`, v.assetId, v.task, v.modelId),
      this.bind(
        "INSERT INTO photos_ai_result (tenant_id, id, library_id, asset_id, task, model_id, connection_id, body, tags, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        id,
        v.libraryId,
        v.assetId,
        v.task,
        v.modelId,
        v.connectionId,
        v.body,
        JSON.stringify(v.tags),
        now,
      ),
      this.bind("INSERT INTO photos_ai_text (rowid, scope, body) SELECT seq, ?3, ?4 FROM photos_ai_result WHERE tenant_id = ?1 AND id = ?2", id, scopeOf(v.libraryId), plain([v.body, ...v.tags].join("\n"))),
    ];
  }

  /** Photos whose text has every word, newest first; `before` is the last hit of the page before. */
  async search(libraryId: string, words: string[], tasks: string[], opts: { limit: number; before?: { takenAt: number; id: string } | null }): Promise<AiHit[]> {
    if (words.length === 0) return [];
    const { match, short } = textMatch([libraryId], words);
    const res = await this.bind(
      `SELECT a.id AS asset_id, a.taken_at, r.task, r.model_id, r.body, max(r.created_at) AS at
       FROM photos_ai_text t
       JOIN photos_ai_result r ON r.seq = t.rowid
       JOIN photos_asset a ON a.id = r.asset_id AND a.tenant_id = r.tenant_id
       WHERE t.photos_ai_text MATCH ?2 AND r.tenant_id = ?1 AND r.library_id = ?3 AND a.library_id = ?3 AND ${SHOWABLE}
         AND r.task IN (SELECT value FROM json_each(?4))
         AND NOT EXISTS (SELECT 1 FROM json_each(?5) w WHERE instr(t.body, w.value) = 0)
         AND (?6 IS NULL OR a.taken_at < ?6 OR (a.taken_at = ?6 AND a.id < ?7))
       GROUP BY a.id ORDER BY a.taken_at DESC, a.id DESC LIMIT ?8`,
      match,
      libraryId,
      JSON.stringify(tasks),
      short,
      opts.before?.takenAt ?? null,
      opts.before?.id ?? null,
      opts.limit,
    ).all<AiHit>();
    return res.results;
  }

  async ofAsset(assetId: string): Promise<{ id: string; task: "caption" | "ocr"; model_id: string; body: string; tags: string; created_at: number }[]> {
    const res = await this.bind("SELECT id, task, model_id, body, tags, created_at FROM photos_ai_result WHERE tenant_id = ?1 AND asset_id = ?2 ORDER BY task, created_at DESC", assetId).all();
    return res.results as Awaited<ReturnType<AiResults["ofAsset"]>>;
  }

  /** How many results each model has in a library. */
  async models(libraryId: string): Promise<AiModelCount[]> {
    const res = await this.bind(
      "SELECT task, model_id, count(*) AS n, max(created_at) AS latest FROM photos_ai_result WHERE tenant_id = ?1 AND library_id = ?2 GROUP BY task, model_id ORDER BY task, model_id",
      libraryId,
    ).all<AiModelCount>();
    return res.results;
  }

  /** Deletes one model's results in a library, for one task or both, and the record that it did them. */
  async deleteModel(libraryId: string, modelId: string, task: string | null): Promise<number> {
    const which = "tenant_id = ?1 AND library_id = ?2 AND model_id = ?3 AND (?4 IS NULL OR task = ?4)";
    const p = [libraryId, modelId, task] as const;
    const [, gone] = await this.db.batch([
      this.bind(`DELETE FROM photos_ai_text WHERE rowid IN (SELECT seq FROM photos_ai_result WHERE ${which})`, ...p),
      this.bind(`DELETE FROM photos_ai_result WHERE ${which}`, ...p),
      this.bind(`DELETE FROM photos_ai_job WHERE ${which} AND state = 'done'`, ...p),
    ]);
    return gone!.meta.changes ?? 0;
  }

  /** Drops everything models said about these photos, for the batch that deletes them: the text read in one must not outlive it. */
  forgetStatements(assetIds: string[]): D1PreparedStatement[] {
    const which = "tenant_id = ?1 AND asset_id IN (SELECT value FROM json_each(?2))";
    const ids = JSON.stringify(assetIds);
    return [
      this.bind(`DELETE FROM photos_ai_text WHERE rowid IN (SELECT seq FROM photos_ai_result WHERE ${which})`, ids),
      this.bind(`DELETE FROM photos_ai_result WHERE ${which}`, ids),
      this.bind(`DELETE FROM photos_ai_job WHERE ${which}`, ids),
    ];
  }

  /** Drops results and jobs of photos that are no longer there. */
  async sweep(): Promise<void> {
    const gone = "tenant_id = ?1 AND NOT EXISTS (SELECT 1 FROM photos_asset a WHERE a.id = asset_id)";
    await this.db.batch([
      this.bind(`DELETE FROM photos_ai_text WHERE rowid IN (SELECT seq FROM photos_ai_result WHERE ${gone})`),
      this.bind(`DELETE FROM photos_ai_result WHERE ${gone}`),
      this.bind(`DELETE FROM photos_ai_job WHERE ${gone}`),
    ]);
  }

  async run(statements: D1PreparedStatement[]): Promise<void> {
    await this.db.batch(statements);
  }
}

export function aiResults(env: ShardEnv, ctx: TenantContext): AiResults {
  return new AiResults(indexDb(env, ctx.shardId), ctx);
}

import type { AiTask } from "@saas/contracts/photos-ai";
import {
  aiJobs, aiPeople, aiResults, aiRoute, aiWorks, contextForTenant, controlScope, encryptedOf, indexScope, parseAiConnection, parseAiOptin,
  type AiConnectionRow, type AiConnectionView, type AiJobRow, type TenantContext,
} from "@saas/photos-db";
import type { Env } from "../env.js";
import { pack } from "./cluster.js";
import { withHome } from "./at-home.js";
import { AiCustodyError, mintAiSecrets } from "./custody.js";
import { admit, report, restsUntil, type CallOutcome, type GovernorState } from "./governor.js";
import { askModel, ModelError, type Answer, type FetchLike } from "./model-calls.js";
import { wakePeople } from "./people-index.js";
import { NoPreview, previewJpeg } from "./preview.js";
import { explain, type StoredStatus } from "./probe.js";
import { aiProvider, modelId, targetOf } from "./providers.js";

// Runs a tenant's AI jobs (ai-integrations design §4, PXI-3). Just before each
// call it reads the library's opt-in, the photo and the connections again, so
// switching AI off, pausing or removing a model, or locking a photo stops the
// next call, not only the next upload. An answer to a call already made is not
// kept if AI was switched off meanwhile.

/** Where a connection's pace is kept; the AiRunner Durable Object holds it. */
export interface Governors {
  of(connectionId: string): GovernorState;
  /** Its state changed and must outlive a crash. */
  changed(connectionId: string): void;
}

const AT_ONCE = 3;
const PER_ROUND = 12;
const MAX_ATTEMPTS = 5;
/** No call starts this long after its round did, so a round of slow models ends well before an alarm's 15 minutes. */
const ROUND_MS = 4 * 60 * 1000;
/** A paused model is not looked at again before this, unless someone changes something. */
const PAUSED_MS = 24 * 60 * 60 * 1000;
/** The longest side of what each task sends; the preview itself is 1440 px. */
export const SIZE: Record<AiTask, number> = { caption: 1024, ocr: 1440, faces: 1440 };

const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 3 * 60 * 60_000];

export interface RunDeps {
  fetchFn?: FetchLike;
  now?: () => number;
}

interface Round {
  env: Env;
  ctx: TenantContext;
  governors: Governors;
  deps: RunDeps;
  endsAt: number;
  secrets: Map<string, Promise<Record<string, string>>>;
  previews: Map<string, Promise<Uint8Array>>;
  requestId: string;
}

export const outcomeOf = (err: unknown): CallOutcome => {
  const code = err instanceof ModelError ? err.code : "unavailable";
  if (code === "auth" || code === "no_credit" || code === "model_not_found") return "auth";
  return code === "unavailable" || code === "throttled" ? code : "answered";
};

function once<T>(m: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let p = m.get(key);
  if (!p) m.set(key, (p = make()));
  return p;
}

/** Keeps an answer and marks the job done, together; neither, when the job was called off meanwhile. */
async function keep(r: Round, j: AiJobRow, c: AiConnectionView, model: string, a: Answer, now: number): Promise<void> {
  const jobs = aiJobs(r.env, r.ctx);
  const results = aiResults(r.env, r.ctx);
  const base = { libraryId: j.library_id, assetId: j.asset_id, modelId: model, connectionId: c.id };
  const save = (): D1PreparedStatement[] | Promise<D1PreparedStatement[]> => {
    if (a.task === "caption") return results.saveStatements({ ...base, task: a.task, body: a.caption, tags: a.tags }, now);
    if (a.task === "ocr") return results.saveStatements({ ...base, task: a.task, body: a.text, tags: [] }, now);
    const faces = a.faces.map(({ embedding, ...f }) => ({ ...f, embedding: pack(embedding) }));
    return aiPeople(r.env, r.ctx).saveFacesStatements({ ...base, imageWidth: a.imageWidth, imageHeight: a.imageHeight, faces }, now);
  };
  try {
    await results.run([jobs.stillRunningStatement(j), ...(await save()), jobs.settleStatement(j, { state: "done", modelId: model }, now)]);
  } catch (err) {
    if (await jobs.isRunning(j)) throw err;
    return;
  }
  if (a.task === "faces" && a.faces.length) await wakePeople(r.env, r.ctx.tenantId, j.library_id);
}

/** Who may be asked about this photo at this moment; a string is why nobody ever will be. */
async function mayAsk(r: Round, j: AiJobRow): Promise<AiConnectionView[] | "paused" | { never: string }> {
  const control = controlScope(r.env, r.ctx);
  const [lib, asset, rows] = await Promise.all([
    control.first<{ ai_optin: string }>("photos_library", { id: j.library_id }, { columns: ["ai_optin"] }),
    indexScope(r.env, r.ctx).first<{ visibility: string; pipeline_state: string }>("photos_asset", { id: j.asset_id, library_id: j.library_id, trashed_at: null }, { columns: ["visibility", "pipeline_state"] }),
    control.select<AiConnectionRow>("photos_ai_connection", { state: { not: "removed" } }),
  ]);
  if ((await encryptedOf(r.env, r.ctx, [j.library_id])).size > 0) return { never: "This library is encrypted: no model can read its photos" };
  const optin = parseAiOptin(lib?.ai_optin);
  const connections = new Map(rows.map((x) => [x.id, parseAiConnection(x)]));
  const task = j.task as AiTask;
  if (aiRoute(optin, connections, task).length === 0) return { never: "AI is off for this library, or no connected model does this" };
  if (!asset || !["timeline", "archive"].includes(asset.visibility)) return { never: "The photo is in the trash, hidden or locked" };
  // Its preview may still be of the file it had before. Being done queues it again.
  if (asset.pipeline_state !== "done") return { never: "The photo has not been processed yet" };
  const works = aiWorks(optin, connections, task);
  return works.length ? works : "paused";
}

async function runJob(r: Round, j: AiJobRow): Promise<void> {
  const now = r.deps.now ?? (() => Date.now());
  const jobs = aiJobs(r.env, r.ctx);
  const settle = (v: Parameters<typeof jobs.settleStatement>[1]) => jobs.settleStatement(j, v, now()).run();
  const task = j.task as AiTask;
  /** Nobody can be asked before then: this job and everything behind it waits, and no preview is read for it. */
  const rest = async (until: number, why: string): Promise<void> => {
    await jobs.defer(j, until, false, why, now());
    await jobs.rest(j.library_id, task, until);
  };
  if (now() > r.endsAt) return jobs.defer(j, 0, false, "Waiting for its turn", now());

  const first = await mayAsk(r, j);
  if (first === "paused") return rest(now() + PAUSED_MS, "The model is paused, or did not pass its last check");
  if ("never" in first) return void (await settle({ state: "skipped", error: first.never }));

  let waitUntil = Infinity;
  let failure: unknown = null;
  const ready = first.filter((c) => {
    const until = restsUntil(r.governors.of(c.id), c.call_cap, now());
    if (until) waitUntil = Math.min(waitUntil, until);
    return until === 0;
  });
  if (ready.length === 0) return rest(waitUntil, "Waiting for the model to be available");

  for (const { id } of ready) {
    // Another model may be tried after a slow one, but not without end.
    if (failure && now() > r.endsAt) break;
    let jpeg: Uint8Array;
    try {
      jpeg = await once(r.previews, `${j.asset_id}:${SIZE[task]}`, () => previewJpeg(r.env, r.ctx, j.asset_id, SIZE[task], r.requestId));
    } catch (err) {
      if (err instanceof NoPreview) return void (await settle({ state: "skipped", error: "The photo has no preview" }));
      failure = err;
      break;
    }
    const governor = r.governors.of(id);
    let secrets: Record<string, string>;
    try {
      const ref = first.find((c) => c.id === id)!.integration_ref;
      secrets = await once(r.secrets, id, () => mintAiSecrets(r.env.INTEGRATIONS_WORKER, r.ctx.orgId, ref, r.requestId));
    } catch (err) {
      // Custody being down says nothing about the model; a missing key does.
      if (err instanceof AiCustodyError && err.status === 404) {
        report(governor, "auth", now());
        r.governors.changed(id);
      }
      failure ??= err;
      continue;
    }
    // Reading the preview took time in which someone may have said no.
    const still = await mayAsk(r, j);
    if (still !== "paused" && "never" in still) return void (await settle({ state: "skipped", error: still.never }));
    const c = still === "paused" ? undefined : still.find((x) => x.id === id);
    const provider = c && aiProvider(c.provider);
    if (!c || !provider) continue;
    const status = c.tasks[task] as StoredStatus;
    // From here to the call nothing is awaited, so a cap cannot be passed by two jobs at once.
    const go = admit(governor, c.call_cap, now());
    r.governors.changed(c.id);
    if (!go.ok) {
      waitUntil = Math.min(waitUntil, go.until);
      continue;
    }
    try {
      const answer = await askModel(targetOf(provider, c.endpoint, secrets, status.model, status.variant ?? 0), task, jpeg, withHome(r.env, r.ctx.tenantId, r.deps.fetchFn));
      report(governor, "answered", now());
      return await keep(r, j, c, modelId(c.provider, status.model), answer, now());
    } catch (err) {
      if (!(err instanceof ModelError)) throw err;
      report(governor, outcomeOf(err), now(), err.retryAfterMs);
      r.governors.changed(c.id);
      failure = err;
    }
  }

  // Nothing was asked: every model is resting or at its cap. That is not an attempt.
  if (!failure) return jobs.defer(j, Number.isFinite(waitUntil) ? waitUntil : now() + BACKOFF_MS[0]!, false, "Waiting for the model to be available", now());
  const why = failure instanceof ModelError ? explain(failure) : "The preview or the key could not be read";
  // A model that is down says nothing about the photo, so such a job is not given up on.
  const aboutPhoto = failure instanceof ModelError && outcomeOf(failure) === "answered";
  if (j.attempts >= MAX_ATTEMPTS && (aboutPhoto || !(failure instanceof ModelError))) return void (await settle({ state: "failed", error: why }));
  const wait = BACKOFF_MS[Math.min(j.attempts, BACKOFF_MS.length) - 1]!;
  await jobs.defer(j, now() + wait, aboutPhoto || !(failure instanceof ModelError), why, now());
}

/** Runs one round of due jobs. Returns how many it took; fewer than a full round means no more are due. */
export async function runRound(env: Env, tenantId: string, governors: Governors, deps: RunDeps = {}): Promise<{ taken: number; full: boolean }> {
  const ctx = await contextForTenant(env, tenantId, "durable-object:ai-runner");
  if (!ctx) return { taken: 0, full: false };
  const now = deps.now ?? (() => Date.now());
  const jobs = aiJobs(env, ctx);
  const taken = await jobs.take(PER_ROUND, now());
  if (taken.length === 0) return { taken: 0, full: false };
  const round: Round = {
    env, ctx, governors, deps,
    endsAt: now() + ROUND_MS,
    secrets: new Map(),
    previews: new Map(),
    requestId: `ai_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`,
  };
  const queue = [...taken];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let j = queue.shift(); j; j = queue.shift()) {
        const job = j;
        // One job's trouble is its own.
        await runJob(round, job).catch((err: unknown) => {
          console.error(JSON.stringify({ at: "ai.runner", task: job.task, error: err instanceof Error ? err.name : "unknown" }));
          return jobs.defer(job, now() + BACKOFF_MS[1]!, true, "Something went wrong on our side", now()).catch(() => undefined);
        });
      }
    }),
  );
  return { taken: taken.length, full: taken.length === PER_ROUND };
}

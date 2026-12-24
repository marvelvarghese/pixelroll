import type { ErasureStep, FilesToGo } from "@saas/contracts/deletion";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { endingWorkspace, erasePerson, eraseWorkspace, noteDeletion, noteWorkspace, sweepSecurityEvents, takeDeletion, workspacesOfDeletion, type Deletion, type DeletionWorkspace } from "@saas/db/erasure";
import { buildIdempotencyKey, enqueueNotification } from "@saas/notifications-client";
import type { Env } from "../env.js";
import { orgPublicId, userPublicId } from "../ids.js";

// Taking apart what was in accounts that are closed (PXN-2). When one is
// closed, and every few minutes after that, each of them is taken a step
// further; every step may be cut off and asked again. The order:
//
//   1. For each workspace that ends: its photos (whose first step shuts what is
//      open without an account), its hostnames, its subscription. When all three
//      say that they are done, its rows here.
//   2. For each that goes on: what this person had in it.
//   3. A last mail, then the person.
//
// Each Worker reads for itself what it may take away (@saas/db/erasure). One that
// does not answer keeps nothing but its own part waiting. It is asked again after
// a time that grows to a day; after ten times the deletion is `stuck`, which
// /health and the log say, and is still tried once a day. One that only waits, for
// more than ten days, is counted there too.

const LEASE_MS = 15 * 60_000;
const WAIT_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
export const STUCK_AFTER = 10;
/** Calls in one run: each is a request of this one. */
const CALLS = 150;

export const deletionOn = (env: Env): boolean => env.ACCOUNT_DELETION === "on";
/**
 * Whether this person can. Where codes are given to whoever asks for them, an
 * address proves nothing: anybody could delete the account, and the files on
 * the storage, of somebody they know. There it is for test addresses alone.
 */
const TEST_ADDRESS = /^[^@\s]+@pixelroll\.test$/i;
export const deletionFor = (env: Env, email: string): boolean => deletionOn(env) && (env.DEBUG_DELIVERY !== "true" || env.ENVIRONMENT === "local" || env.ENVIRONMENT === "dev" || TEST_ADDRESS.test(email));
const wholeDays = (v: string | undefined, or: number): number => (v !== undefined && /^\d{1,3}$/.test(v) ? Number(v) : or);
/** Days before anything is erased. They only delay it: there is no way yet to stop one in them. */
export const undoDays = (env: Env): number => wholeDays(env.ACCOUNT_DELETION_UNDO_DAYS, 0);
/** How long it is kept that somebody, no longer known who, signed in. */
const eventDays = (env: Env): number => wholeDays(env.ACCOUNT_DELETION_KEEP_EVENTS_DAYS, 90);

class Budget {
  private calls = 0;
  constructor(private readonly until: number) {}
  get over(): boolean {
    return this.calls >= CALLS || Date.now() >= this.until;
  }
  spend(): void {
    this.calls++;
  }
}

/** Asks once. Null: it did not work. */
async function ask(worker: Fetcher | undefined, url: string, requestId: string): Promise<ErasureStep | null> {
  const res = await worker?.fetch(url, { method: "POST", headers: { "x-internal-actor": "identity-worker", "x-internal-caller": "identity-worker", "x-request-id": requestId } }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { data?: ErasureStep } | null | undefined;
  return res?.ok && typeof body?.data?.done === "boolean" ? body.data : null;
}

type How = "done" | "waiting" | "problem";
/** Asks until it is done, or has to wait. */
async function through(worker: Fetcher | undefined, url: string, requestId: string, b: Budget): Promise<How> {
  while (!b.over) {
    b.spend();
    const s = await ask(worker, url, requestId);
    if (!s) return "problem";
    if (s.done) return "done";
    if (!s.soon) return "waiting";
  }
  return "waiting";
}

const PHOTOS = "https://photos.internal/v1/internal/organizations";
const GATEWAY = "https://immich-gateway.internal/v1/internal/organizations";
const GRANTS = "https://integrations.internal/v1/internal/storage-grants";
const BILLING = "https://billing.internal/v1/internal/billing/organizations";

/** What is on whose storage, of these workspaces together; null when it cannot be said now. */
export async function filesOf(env: Env, orgIds: string[], requestId: string): Promise<FilesToGo | null> {
  const all = await Promise.all(
    orgIds.map(async (id): Promise<FilesToGo | null> => {
      const res = await env.PHOTOS_WORKER?.fetch(`${PHOTOS}/${orgPublicId(id)}:files`, { headers: { "x-internal-actor": "identity-worker", "x-request-id": requestId } }).catch(() => null);
      return res?.ok ? ((await res.json()) as { data: FilesToGo }).data : null;
    }),
  );
  if (all.some((x) => x === null)) return null;
  return { storage: all.flatMap((x) => x!.storage), encryptedLibraries: all.reduce((n, x) => n + x!.encryptedLibraries, 0) };
}

async function workspaceEnds(env: Env, db: SqlExecutor, w: DeletionWorkspace, requestId: string, b: Budget): Promise<Record<string, How>> {
  const org = orgPublicId(w.orgId);
  const how: Record<string, How> = {
    photos: await through(env.PHOTOS_WORKER, `${PHOTOS}/${org}:ended`, requestId, b),
    hostnames: await through(env.IMMICH_GATEWAY_WORKER, `${GATEWAY}/${org}:ended`, requestId, b),
    billing: await through(env.BILLING_WORKER, `${BILLING}/${org}:ended`, requestId, b),
  };
  // Asked once more, right before: nobody is in it.
  if (Object.values(how).every((x) => x === "done") && (await endingWorkspace(db, w.orgId, new Date()))) {
    // No file needs them any more. Once, and what comes of it changes nothing.
    b.spend();
    await ask(env.INTEGRATIONS_WORKER, `${GRANTS}/${org}:ended`, requestId);
    await eraseWorkspace(db, w.orgId);
  }
  return how;
}

async function lastMail(env: Env, db: SqlExecutor, d: Deletion, filesLeft: number, requestId: string): Promise<boolean> {
  const row = (await db.execute("SELECT email_lower FROM identity_users WHERE id = $1", [d.userId])).rows[0];
  if (!row || env.DEBUG_DELIVERY === "true") return true;
  const sent = await enqueueNotification(
    env,
    { internalActor: "identity-worker", actorSubjectType: "system", actorSubjectId: "identity-worker", requestId },
    {
      orgId: "00000000-0000-0000-0000-000000000000",
      category: "security",
      templateKey: "account.deleted",
      templateData: { files: d.files, filesLeft },
      recipient: { channel: "email", address: row.email_lower as string },
      idempotencyKey: buildIdempotencyKey("account.deleted", d.id),
      correlationId: requestId,
    },
  );
  return sent.ok;
}

/** One deletion, as far as it comes now. */
async function step(env: Env, db: SqlExecutor, d: Deletion, requestId: string, b: Budget): Promise<{ done: boolean; problems: string[] }> {
  const how: Record<string, How>[] = [];
  const all = await workspacesOfDeletion(db, d.id);
  for (const w of all.filter((x) => !x.doneAt)) {
    if (w.ends) how.push(await workspaceEnds(env, db, w, requestId, b));
    else {
      const photos = await through(env.PHOTOS_WORKER, `${PHOTOS}/${orgPublicId(w.orgId)}/members/${userPublicId(d.userId)}:deleted`, requestId, b);
      if (photos === "done") await noteWorkspace(db, w, { doneAt: new Date() });
      how.push({ photos });
    }
  }
  const problems = [...new Set(how.flatMap((h) => Object.entries(h).filter(([, x]) => x === "problem").map(([k]) => k)))].sort();
  const after = await workspacesOfDeletion(db, d.id);
  if (after.some((w) => !w.doneAt)) return { done: false, problems };
  // The mail is worth some tries, and not the deletion.
  const filesLeft = after.reduce((n, w) => n + w.filesLeft, 0);
  if (!(await lastMail(env, db, d, filesLeft, requestId)) && d.attempts < STUCK_AFTER / 2) return { done: false, problems: ["mail"] };
  await erasePerson(db, d.userId);
  return { done: true, problems: [] };
}

/** Takes what is due a step further, for up to `ms`. With `id`, that one only. */
export async function runDeletions(env: Env, ms: number, id?: string): Promise<number> {
  if (!deletionOn(env) || !env.PLATFORM_DB) return 0;
  const db = createSqlExecutor(env.PLATFORM_DB);
  const b = new Budget(Date.now() + ms);
  let done = 0;
  while (!b.over) {
    const d = await takeDeletion(db, new Date(), LEASE_MS, id);
    if (!d) break;
    const requestId = `deletion_${d.id}`;
    const r = await step(env, db, d, requestId, b).catch((err: unknown) => {
      console.error(JSON.stringify({ level: "error", msg: "a deletion stopped", deletion: d.id, error: err instanceof Error ? err.name : "unknown" }));
      return { done: false, problems: ["database"] };
    });
    if (r.done) {
      done++;
      continue;
    }
    // Waiting is no failure: files take their time, and are looked at once more after a while.
    // The tries that failed are not forgotten for it: something else may still fail.
    const attempts = d.attempts + (r.problems.length ? 1 : 0);
    const stuck = attempts >= STUCK_AFTER;
    const wait = r.problems.length ? Math.min(DAY_MS, WAIT_MS * 2 ** Math.min(attempts, 8)) : b.over ? 0 : WAIT_MS;
    await noteDeletion(db, d.id, { state: stuck ? "stuck" : "running", attempts, nextAt: new Date(Date.now() + wait), problem: r.problems.join(" ") || null });
    if (r.problems.length) console.error(JSON.stringify({ level: "error", msg: stuck ? "a deletion is stuck: somebody has to look at it" : "a deletion did not get further", deletion: d.id, attempts, problems: r.problems }));
    if (id) break;
  }
  return done;
}

export async function scheduledDeletions(env: Env, at: Date): Promise<void> {
  await runDeletions(env, 4 * 60_000);
  if (at.getUTCHours() === 4 && at.getUTCMinutes() < 5 && deletionOn(env) && env.PLATFORM_DB) await sweepSecurityEvents(createSqlExecutor(env.PLATFORM_DB), new Date(at.getTime() - eventDays(env) * DAY_MS));
}

import { TransferError, type Copied, type StorageAdapter, type StoredObject } from "@saas/storage-adapters";
import type { TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { ledgerFor } from "./pool-ledger.js";
import { DEFAULT_POOL } from "./placement.js";
import { RESERVED_MS, UPLOAD_DAYS, type UploadOp, type UploadStatus } from "./upload-session.js";

// Copying a file too large for one alarm (large-uploads design §5). The transfer
// queue hands it to an UploadSession that fetches it from the source, part by
// part over as many alarms as it takes, and proves it; and looks in now and then
// until it is there. What follows a copy is the queue's, as for any other file.

/** Not finished, and nothing is wrong: the queue looks again later, and does not count it as a try. */
export class Waiting extends Error {}

/** Refusals to open a session that a later try would hear too. */
const FINAL = new Set(["large_upload_unsupported", "quota_exceeded", "scope_insufficient", "not_found", "tenant_not_found"]);
const DAY = 24 * 60 * 60_000;

/** What the queue keeps of a large copy, until its transfer has ended. */
export interface LargeCopy {
  session: string;
  /** The name it takes at the destination, which no other transfer may take meanwhile. */
  name: string;
  source: StoredObject;
  at: number;
  /** Set once the session has let go: the copy is the owner's from then on, and nothing here may delete it. */
  copied?: Copied & { photo: boolean };
}

export interface LargeCopies {
  get(transferId: string): Promise<LargeCopy | undefined>;
  put(transferId: string, c: LargeCopy): Promise<void>;
  delete(transferId: string): Promise<unknown>;
  all(): Promise<Map<string, LargeCopy>>;
}

async function ask(env: Env, session: string, op: UploadOp): Promise<{ data: UploadStatus | null } | { code: string; message: string }> {
  const ns = env.UPLOAD_SESSION!;
  const res = await ns.get(ns.idFromName(session)).fetch("https://upload-session.internal/", { method: "POST", body: JSON.stringify(op) });
  const b = (await res.json()) as { data?: UploadStatus | null; error?: { code: string; message: string } };
  return b.error ? b.error : { data: b.data ?? null };
}

const sameSha1 = (o: StoredObject, sha1: string): boolean => {
  const said = o.sha1 ?? (o.checksumKind === "sha1" ? o.providerChecksum : null);
  return !said || said.toLowerCase() === sha1;
};

export interface LargeJob {
  id: string;
  from: { connectionId: string; ref: string; adapter: StorageAdapter };
  to: { connectionId: string; adapter: StorageAdapter };
  name: string;
  /** `name`, as the queue compares names. */
  nameKey: string;
  contentType: string;
  /** It is no photo's copy. */
  other: boolean;
  /** What the photo it is must hash to, where that is not known otherwise. */
  sha1: string | null;
  /** Where the copy is, when an earlier run had written that down. */
  targetRef: string | null;
  begin(): Promise<void>;
  refuse(code: string, message: string): Error;
}

/**
 * The finished copy, which is still the session's; throws `Waiting` until there
 * is one, and what went wrong when there will be none. Null when an earlier run
 * did all this, and nothing is known any more but that the copy is there.
 */
export async function largeCopy(env: Env, ctx: TenantContext, copies: LargeCopies, job: LargeJob): Promise<Copied | null> {
  let mine = await copies.get(job.id);
  if (!mine) {
    if (job.targetRef && (await job.to.adapter.head(job.targetRef))) return null;
    const source = await job.from.adapter.head(job.from.ref);
    if (!source) throw new TransferError("source_gone", "the file is no longer there");
    // The bytes are not compared, as they are for a small file: that would read both to their ends.
    if (await job.to.adapter.find(job.name)) throw new TransferError("name_taken", "another file has that name there");
    // Its own reservation: the queue's would end long before the copy does.
    const ledger = env.POOL_LEDGER ? ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL) : null;
    const reservationId = ledger ? (await ledger.call<{ id: string }>({ op: "reserve", connectionId: job.to.connectionId, bytes: Math.max(1, source.sizeBytes), ttlMs: RESERVED_MS })).id : null;
    mine = { session: `${ctx.tenantId}:trf:${job.id}:${crypto.randomUUID()}`, name: job.nameKey, source, at: Date.now() };
    // Written down first: a session nobody knows of would go on by itself.
    await copies.put(job.id, mine);
    const opened = await ask(env, mine.session, { op: "open", who: { tenantId: ctx.tenantId, connectionId: job.to.connectionId }, key: job.name, sizeBytes: source.sizeBytes, contentType: job.contentType, reservationId, source: { connectionId: job.from.connectionId, ref: job.from.ref }, exclusive: true, other: job.other });
    if (!("data" in opened)) {
      if (ledger && reservationId) await ledger.call({ op: "release", reservationId }).catch(() => undefined);
      await copies.delete(job.id);
      // Anything else may pass: the queue tries again, with growing waits.
      throw FINAL.has(opened.code) ? job.refuse(opened.code, opened.message) : new Error(opened.code);
    }
    await job.begin();
    throw new Waiting();
  }
  const now = await ask(env, mine.session, { op: "status" });
  if (!("data" in now)) {
    if (now.code !== "upload_not_found") throw new Waiting();
    const stored = job.targetRef && (await job.to.adapter.head(job.targetRef));
    // It let go of a finished copy, and the answer was lost.
    if (stored) return { source: mine.source, stored, sha256: "", verifiedBy: "reading", already: true };
    // It was never opened, or was given up and forgotten: from the start.
    await copies.delete(job.id);
    throw new Waiting();
  }
  const s = now.data!;
  if (s.phase === "failed") {
    await copies.delete(job.id);
    const { code, message } = s.error ?? { code: "upload_failed", message: "the copy failed" };
    if (code === "source_gone" || code === "source_changed" || code === "name_taken") throw new TransferError(code, message);
    // The provider lost a part: another try can succeed.
    throw code === "upload_lost" ? new Error(code) : job.refuse(code, message);
  }
  if (s.phase !== "stored" || !s.file) throw new Waiting();
  const { path, providerChecksum, checksumKind, sizeBytes, sha1, sha256 } = s.file;
  if (!sameSha1(mine.source, sha1) || (job.sha1 && job.sha1 !== sha1)) throw new TransferError("source_damaged", "the file read is not the one its provider describes");
  // Every byte went through the session, which hashed it and proved what is stored against that.
  return { source: mine.source, stored: { path, providerChecksum, checksumKind, sizeBytes }, sha256: sha256!, verifiedBy: checksumKind === "etag" ? "reading" : "provider", already: false };
}

/**
 * The copy is recorded: the session lets go of it, and only then may a move
 * remove the source. While the session had it, giving the transfer up would have
 * deleted it.
 */
export async function handOver(env: Env, copies: LargeCopies, transferId: string, copied: LargeCopy["copied"]): Promise<void> {
  const mine = await copies.get(transferId);
  if (!mine || !copied) return;
  const said = await ask(env, mine.session, { op: "forget" });
  if (!("data" in said)) throw new Waiting();
  await copies.put(transferId, { ...mine, copied });
}

/**
 * The transfer has ended. A copy that was not handed over is not wanted. True
 * when a file was left at the destination that may not be ours.
 */
export async function endLargeCopy(env: Env, copies: LargeCopies, transferId: string): Promise<boolean> {
  const mine = await copies.get(transferId);
  if (!mine) return false;
  const said = mine.copied ? null : await ask(env, mine.session, { op: "drop" });
  await copies.delete(transferId);
  return said !== null && "data" in said && said.data?.left === true;
}

/** Longer than a session lives: something is wrong that waiting will not mend. */
export const overdue = (c: LargeCopy): boolean => Date.now() - c.at > (UPLOAD_DAYS + 3) * DAY;

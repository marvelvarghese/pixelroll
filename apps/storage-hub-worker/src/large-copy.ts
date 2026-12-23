import { TransferError, type Copied, type StorageAdapter, type StoredObject } from "@saas/storage-adapters";
import type { TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { LedgerError } from "./ledger.js";
import { ledgerFor } from "./pool-ledger.js";
import { DEFAULT_POOL } from "./placement.js";
import { UPLOAD_DAYS, type UploadOp, type UploadStatus } from "./upload-session.js";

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
  /** Where the copy is, when an earlier run had written that down. */
  targetRef: string | null;
  begin(): Promise<void>;
  refuse(code: string, message: string): Error;
}

/**
 * The finished copy; throws `Waiting` until there is one, and what went wrong
 * when there will be none. Null when all of this was done in an earlier run,
 * and only its end was not written down.
 */
export async function largeCopy(env: Env, ctx: TenantContext, copies: LargeCopies, job: LargeJob): Promise<Copied | null> {
  let mine = await copies.get(job.id);
  if (!mine) {
    // The session is let go of last, after the copy is recorded.
    if (job.targetRef && (await job.to.adapter.head(job.targetRef))) return null;
    const source = await job.from.adapter.head(job.from.ref);
    if (!source) throw new TransferError("source_gone", "the file is no longer there");
    // The bytes are not compared, as they are for a small file: that would read both to their ends.
    if (await job.to.adapter.find(job.name)) throw new TransferError("name_taken", "another file has that name there");
    // Its own reservation: the queue's would end long before the copy does.
    const ledger = env.POOL_LEDGER ? ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL) : null;
    const reservationId = ledger ? (await ledger.call<{ id: string }>({ op: "reserve", connectionId: job.to.connectionId, bytes: Math.max(1, source.sizeBytes), ttlMs: (UPLOAD_DAYS + 2) * DAY })).id : null;
    mine = { session: `${ctx.tenantId}:trf:${job.id}:${crypto.randomUUID()}`, name: job.nameKey, source };
    // Written down first: a session nobody knows of would go on by itself.
    await copies.put(job.id, mine);
    const opened = await ask(env, mine.session, { op: "open", who: { tenantId: ctx.tenantId, connectionId: job.to.connectionId }, key: job.name, sizeBytes: source.sizeBytes, contentType: job.contentType, reservationId, source: { connectionId: job.from.connectionId, ref: job.from.ref } }).catch((err: unknown) => {
      throw err instanceof LedgerError ? err : new Waiting();
    });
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
    // Never opened, or forgotten after it was given up: from the start.
    if (now.code === "upload_not_found") await copies.delete(job.id);
    throw new Waiting();
  }
  const s = now.data!;
  if (s.phase === "failed") {
    await copies.delete(job.id);
    const { code, message } = s.error ?? { code: "upload_failed", message: "the copy failed" };
    throw code === "source_gone" || code === "source_changed" ? new TransferError(code, message) : job.refuse(code, message);
  }
  if (s.phase !== "stored" || !s.file) throw new Waiting();
  const { path, providerChecksum, checksumKind, sizeBytes, sha1, sha256 } = s.file;
  if (!sameSha1(mine.source, sha1)) {
    await endLargeCopy(env, copies, job.id, "drop");
    throw new TransferError("source_damaged", "the file read is not the one its provider describes");
  }
  // Every byte went through the session, which hashed it and proved what is stored against that.
  return { source: mine.source, stored: { path, providerChecksum, checksumKind, sizeBytes }, sha256: sha256!, verifiedBy: checksumKind === "etag" ? "reading" : "provider", already: false };
}

/** The transfer has ended: its copy stays and is the owner's (`forget`), or is not wanted (`drop`). */
export async function endLargeCopy(env: Env, copies: LargeCopies, transferId: string, how: "forget" | "drop"): Promise<void> {
  const mine = await copies.get(transferId);
  if (!mine) return;
  await ask(env, mine.session, { op: how });
  await copies.delete(transferId);
}

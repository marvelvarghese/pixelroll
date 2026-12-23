import type { StorageTransfer, TransferState } from "@saas/contracts/photos";
import { controlScope, indexScope, newId, resolveTenant, type TenantContext, type TransferKind } from "@saas/photos-db";
import { audit } from "./alerts.js";
import type { Actor, ConnectionRow } from "./connections.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { MAX_TRANSFER_BYTES, TRANSFER_PRIORITY, wakeTransfers } from "./transfer-queue.js";

// Copying and moving files between connections (storage-hub design §2; PXH-12).
// For owners and admins, as everything that changes storage is.
//
//   POST …/storage/transfers              {kind, fromConnectionId, toConnectionId, files: [{ref, name?}]}
//   GET  …/storage/transfers?state=…      newest first
//   POST …/storage/transfers/{trf}:cancel | :retry

export const TRANSFERS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/transfers$/;
export const TRANSFER_ACTION_RE = /^\/v1\/organizations\/([^/]+)\/storage\/transfers\/(trf_[0-9A-HJKMNP-TV-Z]{26}):(cancel|retry)$/;
const MAX_FILES = 100;
const STATES: TransferState[] = ["queued", "running", "done", "failed", "canceled"];

interface TransferRow {
  id: string;
  kind: StorageTransfer["kind"];
  state: TransferState;
  attempts: number;
  error: string | null;
  from_connection_id: string;
  to_connection_id: string;
  created_at: number;
}

interface FileRow {
  transfer_id: string;
  source_ref: string;
  source_name: string;
  target_name: string;
  size_bytes: number;
  verified_by: "provider" | "reading" | null;
  not_before: number;
  finished_at: number | null;
}

const iso = (at: number) => new Date(at).toISOString();

function toWire(t: TransferRow, f: FileRow): StorageTransfer {
  return {
    id: t.id,
    kind: t.kind,
    state: t.state,
    from: { connectionId: t.from_connection_id, ref: f.source_ref, name: f.source_name },
    to: { connectionId: t.to_connection_id, name: f.target_name },
    sizeBytes: f.size_bytes,
    attempts: t.attempts,
    error: t.error,
    verifiedBy: f.verified_by,
    createdAt: iso(t.created_at),
    finishedAt: f.finished_at === null ? null : iso(f.finished_at),
    nextTryAt: t.state === "queued" && f.not_before > 0 ? iso(f.not_before) : null,
  };
}

async function read(env: Env, ctx: TenantContext, where: Parameters<ReturnType<typeof controlScope>["select"]>[1], limit: number): Promise<StorageTransfer[]> {
  const scope = controlScope(env, ctx);
  const rows = await scope.select<TransferRow>("storage_transfer", where, { orderBy: [["created_at", "desc"], ["id", "desc"]], limit });
  const files = new Map<string, FileRow>();
  // D1 takes 100 values per statement.
  for (let i = 0; i < rows.length; i += 90) {
    for (const f of await scope.select<FileRow>("storage_transfer_file", { transfer_id: { in: rows.slice(i, i + 90).map((r) => r.id) } })) files.set(f.transfer_id, f);
  }
  return rows.flatMap((r) => (files.has(r.id) ? [toWire(r, files.get(r.id)!)] : []));
}

export interface NewTransfer {
  kind: TransferKind;
  from: string;
  to: string;
  ref: string;
  name: string;
  targetName: string;
  sizeBytes: number;
  /** How urgent, 1 to 9, when it is not what its kind is. */
  priority?: number;
  /** A photo's own copy: once proven it becomes one of its rows, in place of `replaces`. */
  copy?: { assetId: string; derivativeId: string | null; replaces: string | null; checksumSha1: string };
  /** Makes this shard of the photo, or with null the whole file from its shards. `from` and `ref` are then only one of what it reads. */
  shard?: { index: number | null; k: number; m: number };
}

/** Puts transfers in the queue and sets it going. The caller has checked who asks and that the connections exist. */
export async function enqueue(env: Env, ctx: TenantContext, items: NewTransfer[], createdBy: string): Promise<string[]> {
  const scope = controlScope(env, ctx);
  const now = Date.now();
  const ids: string[] = [];
  const statements = items.flatMap((t, i) => {
    // In the order given: the queue goes by when each was asked for.
    const at = now + i;
    const id = newId("trf", at);
    ids.push(id);
    return [
      scope.insertStatement("storage_transfer", { id, kind: t.kind, priority: t.priority ?? TRANSFER_PRIORITY[t.kind], asset_id: t.copy?.assetId ?? null, from_connection_id: t.from, to_connection_id: t.to, state: "queued", created_at: at, updated_at: at }),
      scope.insertStatement("storage_transfer_file", { transfer_id: id, source_ref: t.ref, source_name: t.name, target_name: t.targetName, size_bytes: t.sizeBytes, created_by: createdBy }),
      ...(t.copy ? [scope.insertStatement("storage_transfer_copy", { transfer_id: id, asset_id: t.copy.assetId, derivative_id: t.copy.derivativeId, replaces: t.copy.replaces, checksum_sha1: t.copy.checksumSha1 })] : []),
      ...(t.shard ? [scope.insertStatement("storage_transfer_shard", { transfer_id: id, shard_index: t.shard.index, k: t.shard.k, m: t.shard.m })] : []),
    ];
  });
  await scope.atomically(statements);
  await wakeTransfers(env, ctx.tenantId);
  return ids;
}

export async function handleTransfers(request: Request, env: Env, org: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actor.id);
  if (!ctx) return errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
  if (request.method === "GET") {
    const q = new URL(request.url).searchParams;
    const state = q.get("state");
    const limit = q.get("limit") === null ? 50 : Number(q.get("limit"));
    if ((state !== null && !STATES.includes(state as TransferState)) || !Number.isInteger(limit) || limit < 1 || limit > 200) return errorResponse("validation_failed", `state is one of ${STATES.join(", ")}; limit is 1 to 200`, 400, requestId);
    return successResponse(await read(env, ctx, state ? { state } : {}, limit), requestId);
  }
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);

  const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const invalid = (message: string, details?: Record<string, unknown>) => errorResponse("validation_failed", message, 400, requestId, details);
  if (b.kind !== "copy" && b.kind !== "move") return invalid("kind is copy or move");
  const files = Array.isArray(b.files) ? (b.files as { ref?: unknown; name?: unknown }[]) : [];
  if (files.length < 1 || files.length > MAX_FILES) return invalid(`files holds 1 to ${MAX_FILES} files`);
  if (files.some((f) => typeof f?.ref !== "string" || !f.ref || (f.name !== undefined && (typeof f.name !== "string" || !f.name || f.name.length > 1024)))) return invalid("Each file has a ref, and may have a name");
  const named = files.flatMap((f) => (typeof f.name === "string" ? [f.name.normalize("NFC").toLowerCase()] : []));
  if (new Set(named).size !== named.length) return invalid("Two files would get the same name");
  if (new Set(files.map((f) => f.ref)).size !== files.length) return invalid("A file is listed twice");
  if (b.fromConnectionId === b.toConnectionId) return invalid("The two connections are the same");

  const scope = controlScope(env, ctx);
  const connection = (id: unknown) => (typeof id === "string" ? scope.first<ConnectionRow>("storage_connection", { id, state: { not: "removed" } }) : null);
  const [from, to] = await Promise.all([connection(b.fromConnectionId), connection(b.toConnectionId)]);
  if (!from || !to) return errorResponse("not_found", "No such connection", 404, requestId);
  if (from.state === "paused") return errorResponse("connection_paused", `"${from.label}" is paused; resume it first`, 409, requestId);
  if (to.state !== "active" || (to.mode !== "rw" && to.mode !== "append")) return errorResponse("connection_read_only", `"${to.label}" takes no new files`, 409, requestId);
  if (b.kind === "move" && from.mode !== "rw") return errorResponse("connection_read_only", `Files on "${from.label}" may not be removed`, 409, requestId);

  // Names and sizes come from the index, so only files PixelRoll can see are taken.
  const known = new Map<string, { name: string; size_bytes: number }>();
  const index = indexScope(env, ctx);
  const refs = files.map((f) => f.ref as string);
  for (let i = 0; i < refs.length; i += 50) {
    for (const f of await index.select<{ ref: string; name: string; size_bytes: number }>("storage_file", { connection_id: from.id, ref: { in: refs.slice(i, i + 50) } }, { columns: ["ref", "name", "size_bytes"] })) known.set(f.ref, f);
  }
  const unknown = refs.filter((r) => !known.has(r));
  if (unknown.length) return errorResponse("file_not_found", "Some of these files are not on that connection", 404, requestId, { refs: unknown.slice(0, 10) });
  const large = refs.filter((r) => known.get(r)!.size_bytes > MAX_TRANSFER_BYTES);
  if (large.length) return errorResponse("payload_too_large", "Files over 2 GB can't be copied or moved yet", 413, requestId, { refs: large.slice(0, 10) });

  const kind = b.kind;
  const ids = await enqueue(
    env,
    ctx,
    files.map((f) => {
      const { name, size_bytes } = known.get(f.ref as string)!;
      return { kind, from: from.id, to: to.id, ref: f.ref as string, name, targetName: (f.name as string | undefined) ?? name, sizeBytes: size_bytes };
    }),
    actor.id,
  );
  // A move removes files from someone's storage, so who asked for it is on record.
  await audit(env, ctx, "storage.transfer.requested", from, `${kind === "move" ? "Move" : "Copy"} of ${ids.length} ${ids.length === 1 ? "file" : "files"} from "${from.label}" to "${to.label}" requested`, { actor, requestId, payload: { kind, files: ids.length, to: to.id } });
  const made = new Map<string, StorageTransfer>();
  for (let i = 0; i < ids.length; i += 90) for (const t of await read(env, ctx, { id: { in: ids.slice(i, i + 90) } }, 90)) made.set(t.id, t);
  return successResponse(ids.map((id) => made.get(id)!), requestId, 202);
}

export async function handleTransferAction(env: Env, org: string, id: string, action: "cancel" | "retry", actor: Actor, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actor.id);
  const scope = ctx && controlScope(env, ctx);
  if (!ctx || !scope || !(await scope.first("storage_transfer", { id }))) return errorResponse("not_found", "No such transfer", 404, requestId);
  const now = Date.now();
  // Only from the state it makes sense in, whatever the queue does at this moment.
  const changed =
    action === "cancel"
      ? await scope.update("storage_transfer", { id, state: "queued" }, { state: "canceled", updated_at: now })
      : await scope.update("storage_transfer", { id, state: "failed" }, { state: "queued", attempts: 0, error: null, updated_at: now });
  if (changed === 0) return errorResponse("conflict", action === "cancel" ? "Only a transfer that has not started can be cancelled" : "Only a failed transfer can be tried again", 409, requestId);
  await scope.update("storage_transfer_file", { transfer_id: id }, action === "cancel" ? { finished_at: now } : { not_before: 0, finished_at: null });
  if (action === "retry") await wakeTransfers(env, ctx.tenantId);
  return successResponse((await read(env, ctx, { id }, 1))[0]!, requestId);
}

import { controlScope, indexScope, type TenantContext } from "@saas/photos-db";
import { AdapterError } from "@saas/storage-adapters";
import { CustodyError } from "./custody.js";
import { checkCopy, READ_MOST } from "./check.js";
import type { Env } from "./env.js";
import { connectionAdapter } from "./objects.js";
import type { Layout } from "./placement.js";
import type { CopyRow, Look } from "./survey.js";

// Object Lock (placement design §4; PXP-11): one copy of a photo that its
// provider will not delete before a date, whoever asks: a thief with the key, a
// mistake of ours, or the photo's owner. A rule asks for it, the keeper sets it.
//
// What is locked cannot be unlocked by PixelRoll, so nothing is locked before
// the provider was asked whether it is the photo. The lock is on the file, not
// on the photo: a photo can be deleted, and a connection emptied, while a file
// of it is locked. PixelRoll then forgets the file and deletes it when it may.

const DAY = 86_400_000;

/** Whether a connection's bucket has it; asked once and written down. */
export async function lockable(env: Env, ctx: TenantContext, connectionId: string, requestId: string): Promise<boolean> {
  const { adapter } = await connectionAdapter(env, ctx, connectionId, requestId, { priority: 8 });
  const on = adapter.lock ? await adapter.lock.enabled() : false;
  await controlScope(env, ctx).upsertStatement("storage_connection_lock", ["connection_id"], { connection_id: connectionId, object_lock: on ? 1 : 0, asked_at: Date.now() }).run();
  return on;
}

/**
 * Whether any of these connections is a bucket that can lock. `unasked`: none that
 * is known to, and one did not answer. A paused bucket counts if it could before.
 */
export async function canLock(env: Env, ctx: TenantContext, layout: Layout, connectionIds: readonly string[], requestId: string): Promise<"yes" | "no" | "unasked"> {
  let [able, asked] = [false, true];
  for (const id of connectionIds) {
    const state = layout.conns.find((c) => c.id === id)?.state;
    if (state === "paused" && layout.lockable.get(id)) able = true;
    if (state !== "active") continue;
    const on = await lockable(env, ctx, id, requestId).catch(() => null);
    if (on === null) asked = false;
    else if (on) able = true;
  }
  return able ? "yes" : asked ? "no" : "unasked";
}
export const CANNOT_LOCK = {
  no: "none of its connections is a bucket with Object Lock switched on",
  unasked: "whether its connections have Object Lock could not be asked; try again when they answer",
};

/** done: locked; or it cannot be, or is no good copy, and the photo is to be looked at again. */
export async function lockCopy(env: Env, ctx: TenantContext, layout: Layout, { copy, rule, until }: NonNullable<Look["lock"]>, requestId: string, now = Date.now()): Promise<"done" | "unreachable"> {
  const s = indexScope(env, ctx);
  try {
    if (!layout.lockable.has(copy.connection_id)) layout.lockable.set(copy.connection_id, await lockable(env, ctx, copy.connection_id, requestId));
    if (!layout.lockable.get(copy.connection_id)) return "done";
    const { adapter } = await connectionAdapter(env, ctx, copy.connection_id, requestId, { priority: 8 });
    const v = await checkCopy(env, ctx, adapter, copy, { read: false });
    if (v.state !== "ok") {
      await s.update("photos_replica", { id: copy.id, state: "ok", path: copy.path }, { state: v.state === "missing" ? "missing" : "suspect" });
      return "done";
    }
    // Locked before a stop, or by the bucket's own rule: that is what holds.
    const held = await adapter.lock!.get(copy.path);
    const lock = held && held.until > now ? held : await adapter.lock!.set(copy.path, until ?? now + rule.days * DAY, rule.mode);
    const at = { id: copy.id, path: copy.path };
    await s.atomically([
      // Written with the first lock and left alone from then on. A bucket's own rule may hold a file for longer; that is not the photo's date.
      ...(until === undefined ? [s.insertWhenStatement("photos_asset_lock", { asset_id: copy.asset_id, pool_id: rule.pool, locked_until: Math.min(lock.until, now + rule.days * DAY), mode: rule.mode, created_at: now }, { exists: [["photos_replica", at]], absent: [["photos_asset_lock", { asset_id: copy.asset_id, pool_id: rule.pool }]] })] : []),
      s.updateStatement("photos_replica", at, { locked_until: lock.until }),
    ]);
    return "done";
  } catch (err) {
    if (err instanceof AdapterError || err instanceof CustodyError) return "unreachable";
    throw err;
  }
}

/**
 * A locked copy that is gone or is something else was deleted or written over at
 * its provider, which still has it: it is brought back. True when the photo's
 * copy is what it was.
 */
export async function recoverLocked(env: Env, ctx: TenantContext, copy: CopyRow, requestId: string, now = Date.now()): Promise<boolean> {
  if (copy.locked_until === null || copy.locked_until <= now || copy.provider_checksum === null) return false;
  try {
    const { adapter } = await connectionAdapter(env, ctx, copy.connection_id, requestId, { priority: 4 });
    // One too large to be read is believed only with the checksum it had, which a
    // version brought back over another file need not have.
    const large = copy.size_bytes > READ_MOST;
    if (!adapter.lock || !(await adapter.lock.recover(copy.path, copy.provider_checksum, { deletedOnly: large }))) return false;
    const v = await checkCopy(env, ctx, adapter, copy, { read: true }, large ? copy.provider_checksum : null);
    if (v.state !== "ok") return false;
    // One that was written over is a new file at its provider: with another checksum, and not locked yet.
    const held = await adapter.lock.get(copy.path);
    await indexScope(env, ctx).update("photos_replica", { id: copy.id, path: copy.path }, { state: "ok", provider_checksum: v.now.providerChecksum, locked_until: held?.until ?? null, verified_at: now });
    return true;
  } catch (err) {
    if (err instanceof AdapterError || err instanceof CustodyError) return false;
    throw err;
  }
}

import { controlScope, indexScope, type TenantContext } from "@saas/photos-db";
import { AdapterError } from "@saas/storage-adapters";
import { CustodyError } from "./custody.js";
import { checkCopy, READ_MOST } from "./check.js";
import type { Env } from "./env.js";
import { connectionAdapter } from "./objects.js";
import type { Layout, LockRule } from "./placement.js";
import type { CopyRow } from "./survey.js";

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

/** done: locked; or it cannot be, or is no good copy, and the photo is to be looked at again. */
export async function lockCopy(env: Env, ctx: TenantContext, layout: Layout, copy: CopyRow, rule: LockRule, requestId: string, now = Date.now()): Promise<"done" | "unreachable"> {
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
    const lock = held && held.until > now ? held : await adapter.lock!.set(copy.path, now + rule.days * DAY, rule.mode);
    await s.update("photos_replica", { id: copy.id, path: copy.path }, { locked_until: lock.until });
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

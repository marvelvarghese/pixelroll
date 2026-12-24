import { CONTROL_TABLES, INDEX_TABLES } from "./schema.js";
import { controlDb, indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

// Everything PixelRoll knows of a workspace's photos, gone (PXN-2). The photos'
// own files, and what was made from them on the person's storage, are
// photos-worker's to see to before this: it needs these rows to find them.

/** The tables whose rows have no number of their own, and what names a row in them. */
export const KEYED: Record<string, string[]> = {
  storage_file: ["tenant_id", "connection_id", "ref"],
  photos_camera_file: ["tenant_id", "folder_id", "ref"],
  photos_adopted_file: ["tenant_id", "connection_id", "path"],
  photos_import_item: ["tenant_id", "import_id", "ref"],
  photos_import_set: ["tenant_id", "import_id", "ref"],
  photos_import_member: ["tenant_id", "import_id", "set_ref", "item_ref"],
  photos_import_album: ["tenant_id", "user_id", "ref"],
  photos_import_file: ["tenant_id", "import_id", "part_of", "dir", "name", "zip", "at"],
};

/**
 * Deletes up to about `most` rows, and says whether any are left. The row that
 * says there is such a tenant goes last, so a run that is cut off is found and
 * goes on; it is safe to repeat.
 */
export async function eraseTenant(env: ShardEnv, ctx: TenantContext, most = 20_000): Promise<{ rows: number; done: boolean }> {
  let rows = 0;
  for (const [db, tables] of [[indexDb(env, ctx.shardId), INDEX_TABLES], [controlDb(env), CONTROL_TABLES]] as const) {
    for (const table of Object.keys(tables)) {
      const key = (KEYED[table] ?? ["rowid"]).join(", ");
      // A piece at a time: D1 ends a statement that takes too long, and then none of it happened.
      for (;;) {
        if (rows >= most) return { rows, done: false };
        const piece = `SELECT ${key} FROM ${table} WHERE tenant_id = ? ORDER BY ${key} LIMIT ${PIECE}`;
        // The words that were read in photos are in an index that knows no tenant, only the result's number: with it or never.
        const words = table === "photos_ai_result" ? [db.prepare(`DELETE FROM photos_ai_text WHERE rowid IN (${piece})`).bind(ctx.tenantId)] : [];
        const res = await db.batch([...words, db.prepare(`DELETE FROM ${table} WHERE (${key}) IN (${piece})`).bind(ctx.tenantId)]);
        const n = res.at(-1)!.meta.changes ?? 0;
        rows += n;
        if (n < PIECE) break;
      }
    }
  }
  await controlDb(env).prepare("DELETE FROM photos_tenant WHERE id = ?").bind(ctx.tenantId).run();
  return { rows, done: true };
}

const PIECE = 2_000;

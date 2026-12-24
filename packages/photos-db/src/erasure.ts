import { columnsOf, CONTROL_TABLES, INDEX_TABLES } from "./schema.js";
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

/** Tables that others point at, which D1 checks: after those, and in this order. */
const POINTED_AT = ["photos_derivative", "photos_stack", "photos_album", "photos_tag", "photos_asset", "storage_transfer", "storage_scrub_run", "storage_pool", "storage_connection", "immich_server", "photos_shared_link", "photos_library"];
export const inOrder = (tables: object): string[] => Object.keys(tables).sort((a, b) => POINTED_AT.indexOf(a) - POINTED_AT.indexOf(b));
/**
 * Before all others: notes of files to delete, and copies being made. Whoever
 * acts on one spares a file that a photo names; with the photos gone first, an
 * old note could take a file that was to stay.
 */
const NOTES = ["photos_file_delete", "photos_trash_file"];
const COPIES = ["storage_transfer_file", "storage_transfer_copy", "storage_transfer_shard", "storage_transfer"];

/**
 * Deletes up to about `most` rows, and says whether any are left. It is safe to
 * repeat, and to go on with where it was cut off: that there is such a tenant is
 * forgotten by itself, last of all (`forgetTenant`).
 */
export async function eraseTenant(env: ShardEnv, ctx: TenantContext, most = 20_000): Promise<{ rows: number; done: boolean }> {
  let rows = 0;
  const [index, control] = [indexDb(env, ctx.shardId), controlDb(env)];
  for (const [db, tables] of [[index, NOTES], [control, COPIES], [index, inOrder(INDEX_TABLES)], [control, inOrder(CONTROL_TABLES)]] as const) {
    for (const table of tables) {
      const key = (KEYED[table] ?? ["rowid"]).join(", ");
      // A piece at a time: D1 ends a statement that takes too long, and then none of it happened.
      for (;;) {
        if (rows >= most) return { rows, done: false };
        const piece = `SELECT ${key} FROM ${table} WHERE tenant_id = ?${table === "photos_ai_result" ? ` ORDER BY ${key}` : ""} LIMIT ${PIECE}`;
        // The words that were read in photos are in an index that knows no tenant, only the result's number: with it or never.
        const words = table === "photos_ai_result" ? [db.prepare(`DELETE FROM photos_ai_text WHERE rowid IN (${piece})`).bind(ctx.tenantId)] : [];
        const res = await db.batch([...words, db.prepare(`DELETE FROM ${table} WHERE (${key}) IN (${piece})`).bind(ctx.tenantId)]);
        const n = res.at(-1)!.meta.changes ?? 0;
        rows += n;
        if (n < PIECE) break;
      }
    }
  }
  return { rows, done: true };
}

/** Only when nothing of it is left: without this row nobody finds the rest. */
export async function forgetTenant(env: ShardEnv, ctx: TenantContext): Promise<void> {
  await controlDb(env).prepare("DELETE FROM photos_tenant WHERE id = ?").bind(ctx.tenantId).run();
}

const PIECE = 2_000;

/** Ways in that ask nobody whether the workspace is still there, and work that would add to it. */
export async function shutTenant(env: ShardEnv, ctx: TenantContext, now: number): Promise<void> {
  const [db, t] = [controlDb(env), ctx.tenantId];
  await db.batch([
    ...["photos_shared_link_asset", "photos_shared_link", "home_agent_code", "immich_shared_link", "immich_sync_ack", "immich_session_device", "immich_session", "immich_api_key", "immich_app_password", "immich_oauth_code", "photos_camera_folder"].map((x) => db.prepare(`DELETE FROM ${x} WHERE tenant_id = ?`).bind(t)),
    db.prepare("UPDATE immich_server SET state = 'deleted', updated_at = ?2 WHERE tenant_id = ?1 AND state <> 'deleted'").bind(t, now),
  ]);
  // The run goes up, so that whatever is at work on it finds nothing of its own.
  await indexDb(env, ctx.shardId).prepare("UPDATE photos_import SET state = 'cancelled', run = run + 1, updated_at = ?2, finished_at = ?2 WHERE tenant_id = ?1 AND state IN ('running', 'undoing')").bind(t, now).run();
}

/** Home agents, once no file on theirs is to be deleted any more: that goes through them. */
export async function endAgents(env: ShardEnv, ctx: TenantContext, now: number): Promise<void> {
  await controlDb(env).prepare("UPDATE home_agent SET state = 'revoked', updated_at = ?2 WHERE tenant_id = ?1 AND state <> 'revoked'").bind(ctx.tenantId, now).run();
}

/** Where the files are named that PixelRoll wrote to a person's storage. */
const FILES = { photos_replica: "locked_until", photos_shard: "NULL", photos_trash_file: "locked_until" } as const;

/**
 * Every file PixelRoll wrote for this workspace, noted to be deleted from the
 * storage it is on, and forgotten where it was named: up to about `most`. A file
 * that was the person's own before it was a photo is not among them (PXM-1).
 * Only for somebody who said that the files are to go.
 */
export async function releaseFiles(env: ShardEnv, ctx: TenantContext, now: number, most = 10_000): Promise<{ files: number; done: boolean }> {
  const db = indexDb(env, ctx.shardId);
  let files = 0;
  for (const [table, locked] of Object.entries(FILES)) {
    for (;;) {
      if (files >= most) return { files, done: false };
      const ids = (await db.prepare(`SELECT id FROM ${table} WHERE tenant_id = ? LIMIT 1000`).bind(ctx.tenantId).all<{ id: string }>()).results.map((r) => r.id);
      if (ids.length === 0) break;
      const these = "tenant_id = ?1 AND id IN (SELECT value FROM json_each(?2))";
      await db.batch([
        db.prepare(
          `INSERT INTO photos_file_delete (tenant_id, id, connection_id, path, size_bytes, not_before, created_at)
           SELECT tenant_id, 'fdl_' || upper(hex(randomblob(13))), connection_id, path, size_bytes, max(?3, coalesce(${locked}, 0)), ?3 FROM ${table} r
           WHERE ${these} AND NOT EXISTS (SELECT 1 FROM photos_adopted_file f WHERE f.tenant_id = r.tenant_id AND f.connection_id = r.connection_id AND f.path = r.path)`,
        ).bind(ctx.tenantId, JSON.stringify(ids), now),
        db.prepare(`DELETE FROM ${table} WHERE ${these}`).bind(ctx.tenantId, JSON.stringify(ids)),
      ]);
      files += ids.length;
    }
  }
  return { files, done: true };
}

/** What `releaseFiles` would note, by the storage it is on; and libraries whose files say nothing without what goes with the workspace. */
export async function filesToGo(env: ShardEnv, ctx: TenantContext): Promise<{ storage: { name: string; files: number; bytes: number }[]; encryptedLibraries: number }> {
  const n = await indexDb(env, ctx.shardId)
    .prepare(
      `SELECT connection_id AS id, sum(files) AS files, sum(bytes) AS bytes FROM (${Object.keys(FILES)
        .map((t) => `SELECT connection_id, count(*) AS files, sum(size_bytes) AS bytes FROM ${t} r WHERE tenant_id = ?1 AND NOT EXISTS (SELECT 1 FROM photos_adopted_file f WHERE f.tenant_id = r.tenant_id AND f.connection_id = r.connection_id AND f.path = r.path) GROUP BY connection_id`)
        .join(" UNION ALL ")}) GROUP BY connection_id`,
    )
    .bind(ctx.tenantId)
    .all<{ id: string; files: number; bytes: number }>();
  const [labels, encrypted] = await Promise.all([
    controlDb(env).prepare("SELECT id, label FROM storage_connection WHERE tenant_id = ? AND state <> 'removed'").bind(ctx.tenantId).all<{ id: string; label: string }>(),
    controlDb(env).prepare("SELECT count(*) AS n FROM photos_library_encryption WHERE tenant_id = ?").bind(ctx.tenantId).first<{ n: number }>(),
  ]);
  const storage = labels.results.flatMap((c) => n.results.filter((x) => x.id === c.id && x.files > 0).map((x) => ({ name: c.label, files: x.files, bytes: x.bytes })));
  return { storage: storage.sort((a, b) => b.files - a.files), encryptedLibraries: encrypted?.n ?? 0 };
}

/** What stands where a person was, in what others go on using. */
const DELETED = "deleted";
const CONTROL_USER = { immich_sync_ack: "user_id", immich_session_device: "user_id", immich_session: "user_id", immich_api_key: "user_id", immich_app_password: "user_id", immich_oauth_code: "user_id", immich_server_member: "user_id", immich_user: "user_id", photos_upload: "user_id", photos_library_member: "user_id" };
const CONTROL_NAMES = [["photos_library_encryption", "created_by"], ["photos_ai_connection", "created_by"], ["home_agent", "created_by"], ["home_agent_code", "created_by"], ["storage_connection_health", "created_by"], ["storage_transfer_file", "created_by"], ["storage_scrub_scope", "asked_by"], ["storage_rebalance", "asked_by"], ["immich_server", "created_by"]] as const;
const INDEX_USER = { photos_album_member: "user_id", photos_activity: "user_id", photos_memory: "owner_id", photos_device_cursor: "user_id", photos_import_album: "user_id" };
/** What hangs on something of theirs: the table, its column, and whose that is. */
const INDEX_PARTS = [
  ["photos_album_asset", "album_id", "photos_album", "owner_id"], ["photos_album_setting", "album_id", "photos_album", "owner_id"], ["photos_activity", "album_id", "photos_album", "owner_id"], ["photos_album_member", "album_id", "photos_album", "owner_id"],
  ["photos_asset_tag", "tag_id", "photos_tag", "owner_id"], ["photos_stack_asset", "stack_id", "photos_stack", "owner_id"],
  ["photos_import_item", "import_id", "photos_import", "user_id"], ["photos_import_set", "import_id", "photos_import", "user_id"], ["photos_import_member", "import_id", "photos_import", "user_id"], ["photos_import_file", "import_id", "photos_import", "user_id"],
] as const;
const INDEX_NAMES = [["photos_album_asset", "added_by"], ["photos_album_member", "added_by"], ["photos_asset_edit", "updated_by"]] as const;

/** The libraries this person owns: those nobody else is in, and for the others who is to own them now. An editor before somebody who only looks. */
export async function ownedLibraries(env: ShardEnv, ctx: TenantContext, userId: string): Promise<{ id: string; heir: string | null }[]> {
  const r = await controlDb(env)
    .prepare(
      `SELECT m.library_id AS id, (SELECT o.user_id FROM photos_library_member o WHERE o.tenant_id = m.tenant_id AND o.library_id = m.library_id AND o.user_id <> m.user_id
         ORDER BY CASE o.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, o.user_id LIMIT 1) AS heir
       FROM photos_library_member m WHERE m.tenant_id = ?1 AND m.user_id = ?2 AND m.role = 'owner'`,
    )
    .bind(ctx.tenantId, userId)
    .all<{ id: string; heir: string | null }>();
  return r.results;
}

/**
 * Photos that are to go with a person who leaves a workspace that goes on: all
 * in the libraries only they are in, and theirs that were locked, which nobody
 * else could see.
 */
export async function privateAssets(env: ShardEnv, ctx: TenantContext, userId: string, alone: string[], limit: number): Promise<string[]> {
  const r = await indexDb(env, ctx.shardId)
    .prepare("SELECT id FROM photos_asset WHERE tenant_id = ?1 AND (library_id IN (SELECT value FROM json_each(?2)) OR (owner_id = ?3 AND visibility = 'locked')) LIMIT ?4")
    .bind(ctx.tenantId, JSON.stringify(alone), userId, limit)
    .all<{ id: string }>();
  return r.results.map((x) => x.id);
}

/**
 * Everything else of a person in a workspace that goes on, once those photos
 * are gone. Photos they put in libraries that others are in stay there and
 * become the library's owner's. Safe to repeat.
 */
export async function erasePersonRows(env: ShardEnv, ctx: TenantContext, userId: string): Promise<void> {
  const [control, index, t] = [controlDb(env), indexDb(env, ctx.shardId), ctx.tenantId];
  const clear = async (db: D1Database, table: string, where: string, ...v: string[]) => {
    const key = (KEYED[table] ?? ["rowid"]).join(", ");
    for (;;) {
      const r = await db.prepare(`DELETE FROM ${table} WHERE (${key}) IN (SELECT ${key} FROM ${table} WHERE tenant_id = ? AND ${where} LIMIT ${PIECE})`).bind(t, ...v).run();
      if ((r.meta.changes ?? 0) < PIECE) return;
    }
  };
  // What hangs on something of theirs first: with that gone nobody would find it.
  for (const [table, column, of, owner] of INDEX_PARTS) await clear(index, table, `${column} IN (SELECT id FROM ${of} WHERE tenant_id = ? AND ${owner} = ?)`, t, userId);
  for (const f of (await control.prepare("SELECT id FROM photos_camera_folder WHERE tenant_id = ? AND user_id = ?").bind(t, userId).all<{ id: string }>()).results) await clear(index, "photos_camera_file", "folder_id = ?", f.id);
  const own = await ownedLibraries(env, ctx, userId);
  for (const l of own.filter((x) => x.heir === null)) {
    for (const [db, tables] of [[index, INDEX_TABLES], [control, CONTROL_TABLES]] as const)
      for (const table of inOrder(tables)) if (columnsOf(table).includes("library_id") && table !== "photos_library_member") await clear(db, table, "library_id = ?", l.id);
    // Together: their place in it is what it is found by.
    await control.batch([
      control.prepare("DELETE FROM photos_library_member WHERE tenant_id = ? AND library_id = ?").bind(t, l.id),
      control.prepare("DELETE FROM photos_library WHERE tenant_id = ? AND id = ?").bind(t, l.id),
    ]);
  }
  for (const l of own) if (l.heir) await control.prepare("UPDATE photos_library_member SET role = 'owner' WHERE tenant_id = ? AND library_id = ? AND user_id = ?").bind(t, l.id, l.heir).run();

  // Whoever owns the library a photo is in now has it.
  for (;;) {
    const libs = (await index.prepare("SELECT DISTINCT library_id AS id FROM photos_asset WHERE tenant_id = ? AND owner_id = ?").bind(t, userId).all<{ id: string }>()).results.map((r) => r.id);
    if (libs.length === 0) break;
    for (const lib of libs) {
      const heir = await control.prepare("SELECT user_id FROM photos_library_member WHERE tenant_id = ? AND library_id = ? AND user_id <> ? ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, user_id LIMIT 1").bind(t, lib, userId).first<{ user_id: string }>();
      await index.prepare(`UPDATE photos_asset SET owner_id = ? WHERE id IN (SELECT id FROM photos_asset WHERE tenant_id = ? AND owner_id = ? AND library_id = ? LIMIT ${PIECE})`).bind(heir?.user_id ?? DELETED, t, userId, lib).run();
    }
  }

  for (const table of ["photos_album", "photos_tag", "photos_stack"]) await clear(index, table, "owner_id = ?", userId);
  await clear(index, "photos_import", "user_id = ?", userId);
  await clear(index, "photos_partner", "(sharer_id = ? OR shared_with_id = ?)", userId, userId);
  for (const [table, column] of Object.entries(INDEX_USER)) await clear(index, table, `${column} = ?`, userId);
  // What their own devices were to hear. That a partner is gone the other's have yet to hear: it names an id that nobody has any more.
  await clear(index, "photos_change", "entity <> 'partner' AND instr(entity_id, ?) = 1", userId);
  await clear(control, "photos_camera_folder", "user_id = ?", userId);
  await clear(control, "photos_shared_link_asset", "link_id IN (SELECT id FROM photos_shared_link WHERE tenant_id = ? AND owner_id = ?)", t, userId);
  await clear(control, "immich_shared_link", "link_id IN (SELECT id FROM photos_shared_link WHERE tenant_id = ? AND owner_id = ?)", t, userId);
  await clear(control, "photos_shared_link", "owner_id = ?", userId);
  await control.prepare("UPDATE storage_connection_health SET alert_email = NULL WHERE tenant_id = ? AND created_by = ?").bind(t, userId).run();
  for (const [db, names] of [[index, INDEX_NAMES], [control, CONTROL_NAMES]] as const) for (const [table, column] of names) await db.prepare(`UPDATE ${table} SET ${column} = ? WHERE tenant_id = ? AND ${column} = ?`).bind(DELETED, t, userId).run();
  // Their place in the libraries last: it says which are theirs.
  for (const [table, column] of Object.entries(CONTROL_USER)) await clear(control, table, `${column} = ?`, userId);
}

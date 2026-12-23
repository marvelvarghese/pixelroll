import { indexDb, type ShardEnv } from "./resolve.js";
import { newId } from "./ids.js";
import type { IndexScope, TenantContext } from "./scope.js";

// Files on their way out of a person's storage (PXP-10). Noted in the batch
// that forgets the photo; the keeper in storage-hub-worker does the rest.

export interface TrashFile {
  connection_id: string;
  path: string;
  size_bytes: number;
  /** Null when what is there is not what it should be: then whatever is there goes. */
  provider_checksum: string | null;
  locked_until?: number | null;
  /** What people called it; the file's own name when left out. */
  name?: string;
}

export function trashStatements(s: IndexScope, files: TrashFile[], now: number): D1PreparedStatement[] {
  if (files.length === 0) return [];
  return [
    s.insertManyStatement("photos_trash_file", files.map((f) => ({ id: newId("bin", now), connection_id: f.connection_id, path: f.path, name: (f.name || f.path.split("/").at(-1)!).slice(0, 200), size_bytes: f.size_bytes, provider_checksum: f.provider_checksum, locked_until: f.locked_until ?? null, deleted_at: now }))),
  ];
}

/** How many files are in each connection's trash, and their bytes. */
export async function trashByConnection(env: ShardEnv, ctx: TenantContext): Promise<Map<string, { files: number; bytes: number }>> {
  const rows = await indexDb(env, ctx.shardId).prepare("SELECT connection_id, count(*) AS files, sum(size_bytes) AS bytes FROM photos_trash_file WHERE tenant_id = ? GROUP BY connection_id").bind(ctx.tenantId).all<{ connection_id: string; files: number; bytes: number }>();
  return new Map(rows.results.map((r) => [r.connection_id, { files: r.files, bytes: r.bytes }]));
}

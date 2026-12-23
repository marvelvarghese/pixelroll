import { indexScope, type TenantContext } from "@saas/photos-db";
import { AdapterError, verifyCopy, type CopyVerdict, type StorageAdapter } from "@saas/storage-adapters";
import type { Env } from "./env.js";

/** As much as is read to check copies in one go: an alarm has 15 minutes, and some storage is slow. */
export const READ_MOST = 4 * 1024 ** 3;

/** A copy's row, as far as checking it needs. */
export interface Checked {
  id: string;
  /** Set for a photo's own file, not for what was made from it. */
  asset_id: string | null;
  path: string;
  provider_checksum: string | null;
  size_bytes: number;
  sha256: string | null;
}

/**
 * Is a photo's copy still there, and still the photo (verify.ts)? One that was
 * proven by a SHA-1 its provider said, as large uploads straight to Drive or
 * OneDrive are, has no SHA-256 written down. It is then judged by the photo's
 * SHA-1, and the first time it is read its SHA-256 is written down too. A file
 * over `READ_MOST` is not read. Its provider's checksum has to be the one it had
 * when the copy was proven. Where that has changed, or there is none, nothing is
 * known of the file, which is said as if its provider did not answer: size alone
 * must never be the reason that another copy goes.
 */
export async function checkCopy(env: Env, ctx: TenantContext, adapter: StorageAdapter, r: Checked, opts: { read: boolean }, says: string | null = r.provider_checksum): Promise<CopyVerdict> {
  if (r.size_bytes > READ_MOST) {
    const now = await adapter.head(r.path);
    if (!now) return { state: "missing" };
    if (now.sizeBytes !== r.size_bytes) return { state: "damaged", reason: "size" };
    if (now.providerChecksum === null || says === null || now.providerChecksum !== says) throw new AdapterError(adapter.provider, 503, "too large to be read in one go", { code: "unavailable" });
    return { state: "ok", read: false, now };
  }
  const s = indexScope(env, ctx);
  const sha1 = r.asset_id && r.sha256 === null ? ((await s.first<{ checksum_sha1: string }>("photos_asset", { id: r.asset_id }, { columns: ["checksum_sha1"] }))?.checksum_sha1 ?? null) : null;
  const v = await verifyCopy(adapter, { path: r.path, providerChecksum: says, sizeBytes: r.size_bytes, sha256: r.sha256, sha1 }, opts);
  if (v.state === "ok" && v.sha256) {
    await s.update("photos_replica", { id: r.id, path: r.path, sha256: null }, { sha256: v.sha256 });
    r.sha256 = v.sha256;
  }
  return v;
}

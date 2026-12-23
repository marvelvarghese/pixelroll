import { indexScope, type TenantContext } from "@saas/photos-db";
import { AiCustodyError, eraseImportKey } from "../ai/custody.js";
import type { Env } from "../env.js";
import type { ImportRow } from "./job.js";

/** Erases the key an import was given. Custody not answering is no failure: the daily sweep asks again. */
export async function forgetKey(env: Env, ctx: TenantContext, row: Pick<ImportRow, "id" | "credential_ref">, requestId: string): Promise<void> {
  if (!row.credential_ref) return;
  try {
    await eraseImportKey(env.INTEGRATIONS_WORKER, ctx.orgId, row.credential_ref, requestId);
  } catch (err) {
    if (err instanceof AiCustodyError) return;
    throw err;
  }
  await indexScope(env, ctx).update("photos_import", { id: row.id, credential_ref: row.credential_ref }, { credential_ref: null });
}

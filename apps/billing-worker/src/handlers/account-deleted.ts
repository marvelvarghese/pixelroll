import type { ErasureStep } from "@saas/contracts/deletion";
import { createBillingRepository } from "@saas/db/billing";
import { createSqlExecutor } from "@saas/db/d1";
import { endingWorkspace } from "@saas/db/erasure";
import { buildBillingProviderRegistry } from "../billing-provider/polar.js";
import type { BillingProviderRegistry } from "../billing-provider/registry.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse } from "../http.js";
import { orgPublicId } from "../ids.js";

// POST /v1/internal/billing/organizations/{org}:ended, from identity-worker over
// its binding: the workspace ends with the account of its only person (PXN-2),
// so nothing is charged for it any more, from now on and not from the end of
// the month. Whether it ends is read from the record of the deletion. What was
// paid stays with the provider, who has to keep it. Safe to repeat.

export const ENDED_RE = /^\/v1\/internal\/billing\/organizations\/([^/]+):ended$/;
const MOST = 10;

export async function handleAccountDeleted(request: Request, env: Env, requestId: string, orgId: string | null, deps: { registry?: BillingProviderRegistry; now?: Date } = {}): Promise<Response> {
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const db = createSqlExecutor(env.PLATFORM_DB);
  if (!orgId || !(await endingWorkspace(db, orgId, deps.now ?? new Date()))) return errorResponse("precondition_failed", "No deleted account says so", 409, requestId);
  const mine = await createBillingRepository(db).getActiveSubscription(orgId);
  if (!mine.ok && mine.error.kind !== "not_found") return errorResponse("internal_error", "Billing could not be read", 503, requestId);
  const provider = (deps.registry ?? buildBillingProviderRegistry(env)).resolve(env);
  const known = mine.ok ? mine.value.providerSubscriptionId : null;
  if (!provider.ok) return known ? errorResponse("provider_unavailable", "Billing provider not configured", 503, requestId) : successResponse({ done: true } satisfies ErasureStep, requestId);
  try {
    // What the provider has counts, not what we last heard: a message may have been lost.
    for (let n = 0; n < MOST; n++) {
      const ended = await provider.provider.endSubscriptions(orgPublicId(orgId));
      if (ended === 0) return successResponse({ done: true } satisfies ErasureStep, requestId);
    }
    return errorResponse("provider_error", "The provider goes on naming subscriptions", 502, requestId);
  } catch {
    return errorResponse("provider_error", "The subscription could not be ended", 502, requestId);
  }
}

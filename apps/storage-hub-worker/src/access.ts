import { fetchAuthorizationContext } from "./membership-client.js";
import { errorResponse } from "./http.js";

/**
 * Is the actor a member of the org? Every org-scoped photos route asks first;
 * a non-member gets 404, not 403, so an org's existence does not leak.
 * Membership answers through the membership worker's internal route.
 */
export async function requireMember(
  membership: Fetcher | undefined,
  actor: { id: string; type: string },
  orgId: string,
  requestId: string,
): Promise<Response | null> {
  if (!membership) return errorResponse("internal_error", "Membership service unavailable", 503, requestId);
  const ctx = await fetchAuthorizationContext(membership, actor.id, actor.type, orgId, requestId);
  if (!ctx.ok) return errorResponse("internal_error", "Membership service unavailable", 503, requestId);
  const member = ctx.memberships.some((m) => m.scope.orgId === orgId);
  return member ? null : errorResponse("not_found", "Organization not found", 404, requestId);
}

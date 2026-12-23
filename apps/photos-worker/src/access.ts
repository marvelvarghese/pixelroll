import { fetchAuthorizationContext } from "./membership-client.js";
import { errorResponse } from "./http.js";

const ORG_ID_RE = /^org_([0-9a-f]{32})$/;

/** `org_<32 hex>` → the org's UUID, as membership stores it; null if malformed. */
export function orgUuid(publicId: string): string | null {
  const m = ORG_ID_RE.exec(publicId);
  if (!m) return null;
  const h = m[1]!;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Is the actor a member of the org? Every org-scoped photos route asks first;
 * a non-member, or an org id that is not one, gets 404 (not 403), so an org's
 * existence does not leak. Membership answers through the membership worker's
 * internal route, which takes the org's UUID.
 *
 * With `manage`, the member must also be an owner or admin of the org, as for
 * storage; another member gets 403.
 */
export async function requireMember(
  membership: Fetcher | undefined,
  actor: { id: string; type: string },
  orgId: string,
  requestId: string,
  need: "read" | "manage" = "read",
): Promise<Response | null> {
  const uuid = orgUuid(orgId);
  if (!uuid) return errorResponse("not_found", "Organization not found", 404, requestId);
  if (!membership) return errorResponse("internal_error", "Membership service unavailable", 503, requestId);
  const ctx = await fetchAuthorizationContext(membership, actor.id, actor.type, uuid, requestId);
  if (!ctx.ok) return errorResponse("internal_error", "Membership service unavailable", 503, requestId);
  const mine = ctx.memberships.filter((m) => m.scope.orgId === uuid);
  if (mine.length === 0) return errorResponse("not_found", "Organization not found", 404, requestId);
  if (need === "manage" && !mine.some((m) => m.scope.kind === "organization" && (m.role === "owner" || m.role === "admin"))) {
    return errorResponse("forbidden", "Only an owner or admin of the workspace can change this", 403, requestId);
  }
  return null;
}

/** Does this person belong to the workspace? False, too, when membership cannot say: nothing is shared on a guess. */
export async function isMember(membership: Fetcher | undefined, userId: string, orgId: string, requestId: string): Promise<boolean> {
  const uuid = orgUuid(orgId);
  if (!uuid || !membership) return false;
  const ctx = await fetchAuthorizationContext(membership, userId, "user", uuid, requestId);
  return ctx.ok && ctx.memberships.some((m) => m.scope.orgId === uuid);
}

export type OrgRole = "owner" | "admin" | "member" | "none" | "unknown";

/** What someone is in the workspace, where that decides more than whether they belong; `unknown` when membership does not answer. */
export async function orgRole(membership: Fetcher | undefined, actor: { id: string; type: string }, orgId: string, requestId: string): Promise<OrgRole> {
  const uuid = orgUuid(orgId);
  if (!uuid) return "none";
  if (!membership) return "unknown";
  const ctx = await fetchAuthorizationContext(membership, actor.id, actor.type, uuid, requestId);
  if (!ctx.ok) return "unknown";
  const mine = ctx.memberships.filter((m) => m.scope.orgId === uuid);
  const has = (role: string) => mine.some((m) => m.scope.kind === "organization" && m.role === role);
  return has("owner") ? "owner" : has("admin") ? "admin" : mine.length ? "member" : "none";
}

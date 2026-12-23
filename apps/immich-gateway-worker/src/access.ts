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

/** What someone is in a workspace. `unknown`: membership did not answer, so nothing may be decided from it. */
export type Standing = "manager" | "member" | "none" | "unknown";

/** A manager is an owner or admin of the workspace: they make and change its servers (design §2). */
export async function standingOf(membership: Fetcher | undefined, actor: { id: string; type: string }, orgId: string, requestId: string): Promise<Standing> {
  const uuid = orgUuid(orgId);
  if (!uuid) return "none";
  if (!membership) return "unknown";
  const ctx = await fetchAuthorizationContext(membership, actor.id, actor.type, uuid, requestId);
  if (!ctx.ok) return "unknown";
  const mine = ctx.memberships.filter((m) => m.scope.orgId === uuid);
  if (mine.length === 0) return "none";
  return mine.some((m) => m.scope.kind === "organization" && (m.role === "owner" || m.role === "admin")) ? "manager" : "member";
}

/**
 * The actor's standing in the org. Every platform route asks first; a
 * non-member, or an org id that is not one, gets 404 (not 403), so an org's
 * existence does not leak.
 */
export async function requireMember(membership: Fetcher | undefined, actor: { id: string; type: string }, orgId: string, requestId: string): Promise<"manager" | "member" | Response> {
  const standing = await standingOf(membership, actor, orgId, requestId);
  if (standing === "none") return errorResponse("not_found", "Organization not found", 404, requestId);
  if (standing === "unknown") return errorResponse("internal_error", "Membership service unavailable", 503, requestId);
  return standing;
}

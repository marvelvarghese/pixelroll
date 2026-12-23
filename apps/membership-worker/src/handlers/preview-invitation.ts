import type { Env } from "../env.js";
import type { AcceptActorContext } from "./accept-invitation.js";
import type { MembershipRepository } from "@saas/db/membership";
import { createMembershipRepository } from "@saas/db/membership";
import { createSqlExecutor } from "@saas/db/d1";
import { errorResponse, successResponse } from "../http.js";
import { hashToken, orgPublicId, parseOrgPublicId } from "../ids.js";

const TOKEN_RE = /^[0-9a-f]{64}$/;

export interface PreviewInvitationDeps {
  repo: Pick<MembershipRepository, "previewInvitation">;
  now?: () => Date;
}

/**
 * What an invitation leads to, before somebody takes it: the workspace's name,
 * the role, and until when. One that is wrong, used, over, cancelled or for
 * another address is the same "not found".
 */
export async function handlePreviewInvitation(request: Request, env: Env, requestId: string, actor: AcceptActorContext, orgIdParam: string, deps?: PreviewInvitationDeps): Promise<Response> {
  const none = () => errorResponse("not_found", "Invitation not found", 404, requestId);
  const orgId = parseOrgPublicId(orgIdParam);
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const token = body && typeof body === "object" ? body.token : undefined;
  if (!orgId || typeof token !== "string" || !TOKEN_RE.test(token)) return none();
  if (!deps && !env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps?.repo ?? createMembershipRepository(executor!);
    const found = await repo.previewInvitation({ tokenHash: await hashToken(token), orgId, emailLower: actor.email.toLowerCase(), subjectId: actor.subjectId, now: deps?.now?.() ?? new Date() });
    if (!found.ok) return found.error.kind === "not_found" ? none() : errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    const { organization, role, expiresAt, member } = found.value;
    return successResponse({ organization: { ...organization, id: orgPublicId(organization.id) }, role, expiresAt: expiresAt.toISOString(), alreadyMember: member }, requestId);
  } finally {
    await executor?.dispose();
  }
}

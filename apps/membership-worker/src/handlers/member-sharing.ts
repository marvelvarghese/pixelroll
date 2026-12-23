import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import type { Env } from "../env.js";
import { errorResponse, successResponse } from "../http.js";
import { orgPublicId, parseMemberPublicId, parseOrgPublicId } from "../ids.js";
import { sharingOf } from "../photos-client.js";
import type { ActorContext } from "../router.js";
import { mayEnd } from "./remove-member.js";

/** What ends with somebody's place here, to say before it does. For them, and for whoever may remove them. */
export async function handleMemberSharing(env: Env, requestId: string, actor: ActorContext, orgIdParam: string, memberIdParam: string): Promise<Response> {
  const [orgId, memberId] = [parseOrgPublicId(orgIdParam), parseMemberPublicId(memberIdParam)];
  if (!orgId || !memberId) return errorResponse("not_found", "Member not found", 404, requestId);
  if (!env.PLATFORM_DB || !env.POLICY_WORKER) return errorResponse("internal_error", "Service unavailable", 503, requestId);
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createMembershipRepository(executor);
    const mine = await repo.listRoleAssignments(orgId, actor.subjectId);
    if (!mine.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    const refused = await mayEnd(repo, env.POLICY_WORKER, { actor, orgId, memberId, mine: mine.value, requestId });
    if (refused) return refused;
    const member = await repo.getMemberById(orgId, memberId);
    if (!member.ok) return errorResponse("not_found", "Member not found", 404, requestId);
    const sharing = await sharingOf(env, orgPublicId(orgId), member.value.subjectId, requestId);
    return sharing ? successResponse(sharing, requestId) : errorResponse("internal_error", "Could not say what they share", 503, requestId);
  } finally {
    await executor.dispose();
  }
}

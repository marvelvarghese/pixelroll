import type { Env } from "../env.js";
import type { ActorContext } from "../router.js";
import type { MembershipRepository, RoleAssignment } from "@saas/db/membership";
import type { Uuid } from "@saas/db/ids";
import type { EventsRepository } from "@saas/db/events";
import { createSqlExecutor } from "@saas/db/d1";
import { createMembershipRepository } from "@saas/db/membership";
import { createEventsRepository } from "@saas/db/events";
import { authorizeViaPolicy } from "../policy-client.js";
import { successResponse, errorResponse } from "../http.js";
import { endSharing } from "../photos-client.js";
import { CHANGED_MEANWHILE, mayChange } from "../roles.js";
import { parseOrgPublicId, parseMemberPublicId, memberPublicId, orgPublicId } from "../ids.js";

export interface RemoveMemberDeps {
  repo: Pick<MembershipRepository, "listRoleAssignments" | "getMemberById" | "removeMember" | "countActiveOwners" | "revokeAllRoleAssignments">;
  eventsRepo?: Pick<EventsRepository, "appendEventWithAudit">;
  now?: () => Date;
  generateId?: () => string;
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let hex = "";
  for (let i = 0; i < buf.length; i++) {
    hex += buf[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

/** Null when this person may end that membership: their own, or that of somebody not above them. */
export async function mayEnd(
  repo: Pick<MembershipRepository, "getMemberById" | "listRoleAssignments">,
  policyWorker: Fetcher,
  q: { actor: ActorContext; orgId: Uuid; memberId: string; mine: RoleAssignment[]; requestId: string },
): Promise<Response | null> {
  const found = await repo.getMemberById(q.orgId, q.memberId);
  // Anybody may leave; removing somebody else takes a role for it.
  if (found.ok && found.value.subjectType === q.actor.subjectType && found.value.subjectId === q.actor.subjectId) return null;
  const authResult = await authorizeViaPolicy(policyWorker, {
    actor: q.actor,
    action: "organization.member.remove",
    resource: { kind: "member", id: q.memberId, orgId: q.orgId },
    orgId: q.orgId,
    roleAssignments: q.mine,
    requestId: q.requestId,
  });
  if (!authResult.allow) {
    return errorResponse("not_found", "Organization not found", 404, q.requestId);
  }
  if (!found.ok) return null;
  const theirs = await repo.listRoleAssignments(q.orgId, found.value.subjectId);
  if (!theirs.ok) {
    return errorResponse("internal_error", "An unexpected error occurred", 500, q.requestId);
  }
  return mayChange(q.mine, theirs.value) ? null : errorResponse("forbidden", "Only an owner can remove an owner", 403, q.requestId);
}

export async function handleRemoveMember(
  env: Env,
  requestId: string,
  actor: ActorContext,
  orgIdParam: string,
  memberIdParam: string,
  deps?: RemoveMemberDeps,
): Promise<Response> {
  const orgUuid = parseOrgPublicId(orgIdParam);
  if (!orgUuid) {
    return errorResponse("not_found", "Organization not found", 404, requestId);
  }

  const memberUuid = parseMemberPublicId(memberIdParam);
  if (!memberUuid) {
    return errorResponse("not_found", "Member not found", 404, requestId);
  }

  if (!deps && !env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  if (!env.POLICY_WORKER) {
    return errorResponse("internal_error", "Service unavailable", 503, requestId);
  }

  const policyWorker = env.POLICY_WORKER;
  const executor = deps ? null : createSqlExecutor(env.PLATFORM_DB!);
  try {
    const repo = deps ? deps.repo : createMembershipRepository(executor!);

    const rolesResult = await repo.listRoleAssignments(orgUuid, actor.subjectId);
    if (!rolesResult.ok) {
      return errorResponse("not_found", "Organization not found", 404, requestId);
    }

    const refused = await mayEnd(repo, policyWorker, { actor, orgId: orgUuid, memberId: memberUuid, mine: rolesResult.value, requestId });
    if (refused) return refused;

    const now = deps?.now ? deps.now() : new Date();
    const genId = deps?.generateId ?? (() => randomHex(16));

    if (executor && "transaction" in executor) {
      const result = await executor.transaction(async (txExec) => {
        const txRepo = createMembershipRepository(txExec);
        const txEventsRepo = createEventsRepository(txExec);

        const memberResult = await txRepo.getMemberById(orgUuid, memberUuid);
        if (!memberResult.ok) {
          return { error: memberResult.error.kind === "removed" ? "removed" as const : "not_found" as const };
        }

        const member = memberResult.value;
        const targetRoles = await txRepo.listRoleAssignments(orgUuid, member.subjectId);
        if (!targetRoles.ok) {
          return { error: "internal" as const };
        }

        const isOwner = targetRoles.value.some((r) => r.scopeKind === "organization" && r.role === "owner");
        if (isOwner) {
          const ownerCount = await txRepo.countActiveOwners(orgUuid);
          if (!ownerCount.ok) {
            return { error: "internal" as const };
          }
          if (ownerCount.value <= 1) {
            return { error: "last_owner" as const };
          }
        }

        // Asked again where it is written; their roles end with it.
        const removeResult = await txRepo.removeMember(orgUuid, memberUuid, now, actor.subjectId);
        if (!removeResult.ok) {
          if (removeResult.error.kind !== "not_found") return { error: "internal" as const };
          return { error: (await txRepo.getMemberById(orgUuid, memberUuid)).ok ? "changed" as const : "not_found" as const };
        }
        const revokedCount = targetRoles.value.length;
        const previousRoles = targetRoles.value.filter((r) => r.scopeKind === "organization").map((r) => r.role);

        const eventResult = await txEventsRepo.appendEventWithAudit({
          event: {
            id: genId(),
            type: "membership.removed",
            version: 1,
            source: "membership-worker",
            occurredAt: now,
            actorType: actor.subjectType,
            actorId: actor.subjectId,
            orgId: orgUuid,
            subjectKind: "member",
            subjectId: memberUuid,
            requestId,
            payload: { memberId: memberPublicId(memberUuid), previousRoles, revokedRoleCount: revokedCount },
          },
          audit: {
            id: genId(),
            category: "membership",
            description: `Member ${memberPublicId(memberUuid)} removed from organization`,
          },
        });

        if (!eventResult.ok) {
          throw new Error("event_append_failed");
        }

        return { member: removeResult.value };
      });

      if ("error" in result) {
        if (result.error === "not_found" || result.error === "removed") {
          return errorResponse("not_found", "Member not found", 404, requestId);
        }
        if (result.error === "last_owner") {
          return errorResponse("precondition_failed", "Cannot remove the last active owner", 422, requestId);
        }
        if (result.error === "changed") {
          return errorResponse("conflict", CHANGED_MEANWHILE, 409, requestId);
        }
        return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }

      // They are out whether or not this works. Let in again meanwhile, what
      // they share from then on is not to end with it.
      const { subjectId } = result.member;
      const liveRepo = createMembershipRepository(executor);
      const stillOut = async () => {
        const is = await liveRepo.memberStatus(orgUuid, subjectId);
        return !is.ok || is.value !== "active";
      };
      await endSharing(env, orgPublicId(orgUuid), subjectId, requestId, { while: stillOut });

      const publicMember = {
        id: memberPublicId(result.member.id),
        subjectType: result.member.subjectType,
        subjectId: result.member.subjectId,
        status: "removed",
        joinedAt: result.member.createdAt.toISOString(),
        roles: [],
      };
      return successResponse({ member: publicMember }, requestId, 200);
    }

    // Non-transactional path (unit tests with injected deps)
    const memberResult = await repo.getMemberById(orgUuid, memberUuid);
    if (!memberResult.ok) {
      return errorResponse("not_found", "Member not found", 404, requestId);
    }

    const member = memberResult.value;
    const targetRoles = await repo.listRoleAssignments(orgUuid, member.subjectId);
    if (!targetRoles.ok) {
      return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
    }

    const isOwner = targetRoles.value.some((r) => r.scopeKind === "organization" && r.role === "owner");
    if (isOwner) {
      const ownerCount = await repo.countActiveOwners(orgUuid);
      if (!ownerCount.ok) {
        return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }
      if (ownerCount.value <= 1) {
        return errorResponse("precondition_failed", "Cannot remove the last active owner", 422, requestId);
      }
    }

    const removeResult = await repo.removeMember(orgUuid, memberUuid, now);
    if (!removeResult.ok) {
      return errorResponse("not_found", "Member not found", 404, requestId);
    }

    const revokedRoles = await repo.revokeAllRoleAssignments(orgUuid, member.subjectId, now);
    const revokedCount = revokedRoles.ok ? revokedRoles.value.length : 0;
    const previousRoles = targetRoles.value.filter((r) => r.scopeKind === "organization").map((r) => r.role);

    if (deps?.eventsRepo) {
      const eventResult = await deps.eventsRepo.appendEventWithAudit({
        event: {
          id: genId(),
          type: "membership.removed",
          version: 1,
          source: "membership-worker",
          occurredAt: now,
          actorType: actor.subjectType,
          actorId: actor.subjectId,
          orgId: orgUuid,
          subjectKind: "member",
          subjectId: memberUuid,
          requestId,
          payload: { memberId: memberPublicId(memberUuid), previousRoles, revokedRoleCount: revokedCount },
        },
        audit: {
          id: genId(),
          category: "membership",
          description: `Member ${memberPublicId(memberUuid)} removed from organization`,
        },
      });

      if (!eventResult.ok) {
        return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      }
    }

    const publicMember = {
      id: memberPublicId(member.id),
      subjectType: member.subjectType,
      subjectId: member.subjectId,
      status: "removed",
      joinedAt: member.createdAt.toISOString(),
      roles: [],
    };
    return successResponse({ member: publicMember }, requestId, 200);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    if (executor) await executor.dispose();
  }
}

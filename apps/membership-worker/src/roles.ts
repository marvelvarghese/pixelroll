import type { RoleAssignment } from "@saas/db/membership";

// Who may give, change or take away which role. The policy worker says whether
// somebody manages people at all; this says how far that goes: nobody gives a
// role above their own, and nobody changes or removes somebody above them.

const RANK: Record<string, number> = { viewer: 0, builder: 1, billing_admin: 1, admin: 2, owner: 3 };
const UNKNOWN = 99;

/** The highest role somebody has in the organization itself; -1 for none. */
export function rankOf(assignments: Pick<RoleAssignment, "role" | "scopeKind">[]): number {
  return Math.max(-1, ...assignments.filter((r) => r.scopeKind === "organization").map((r) => RANK[r.role] ?? -1));
}
/** The rules are asked before a change and again inside it; between the two somebody else changed something. */
export const CHANGED_MEANWHILE = "Somebody changed this at the same moment. Look at it again, then try once more.";
export const mayGive = (mine: Pick<RoleAssignment, "role" | "scopeKind">[], role: string): boolean => (RANK[role] ?? UNKNOWN) <= rankOf(mine);
export const mayChange = (mine: Pick<RoleAssignment, "role" | "scopeKind">[], theirs: Pick<RoleAssignment, "role" | "scopeKind">[]): boolean => rankOf(theirs) <= rankOf(mine);

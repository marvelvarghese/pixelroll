import type { PublicMember } from "@saas/contracts/membership";

// The platform's roles as people meet them here. No React.

export type PersonRole = "owner" | "admin" | "member";
/** What an ordinary member is called where it is kept. */
export const STORED: Record<PersonRole, "owner" | "admin" | "builder"> = { owner: "owner", admin: "admin", member: "builder" };

export const PERSON_ROLE: Record<PersonRole, { label: string; help: string }> = {
  owner: { label: "Owner", help: "Decides everything, and can make others owner." },
  admin: { label: "Admin", help: "Also invites and removes people, and looks after the storage." },
  member: { label: "Member", help: "Keeps their own photos here, and sees what others share with them." },
};

export const roleFrom = (stored: string | undefined): PersonRole => (stored === "owner" || stored === "admin" ? stored : "member");
export const roleOf = (m: PublicMember): PersonRole => {
  const roles = m.roles.filter((r) => r.scopeKind === "organization").map((r) => r.role);
  return roles.includes("owner") ? "owner" : roles.includes("admin") ? "admin" : "member";
};
const RANK: Record<PersonRole, number> = { member: 0, admin: 1, owner: 2 };
/** The roles somebody may give: up to their own. */
export const givable = (mine: PersonRole): PersonRole[] => (mine === "member" ? [] : (["member", "admin", "owner"] as const).filter((r) => RANK[r] <= RANK[mine]));
export const mayManage = (mine: PersonRole, theirs: PersonRole): boolean => mine !== "member" && RANK[theirs] <= RANK[mine];

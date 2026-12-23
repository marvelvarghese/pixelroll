import type { PublicMember } from "@saas/contracts/membership";
import { givable, mayManage, roleOf } from "@web-console-next/components/photos/roles";
import { invitationAddress, keepInvitation, readInvitation } from "@web-console-next/lib/invitation-link";
import { resolvePostAuthDestination } from "@web-console-next/lib/last-org";

const invitation = { orgId: `org_${"a".repeat(32)}`, token: "0f".repeat(32) };
const client = { auth: { getProfile: async () => ({ user: { lastOrgSlug: "mine" } }) }, organizations: { list: async () => ({ organizations: [] }) } };

function tab() {
  const held = new Map<string, string>();
  const storage = { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) };
  (globalThis as Record<string, unknown>).window = { sessionStorage: storage, localStorage: storage };
}
afterEach(() => void delete (globalThis as Record<string, unknown>).window);

test("an invitation's secret is only after the #", () => {
  const url = new URL(invitationAddress("https://photos.test", invitation));
  expect(url.pathname + url.search).toBe("/join");
  expect(readInvitation(url.hash)).toEqual(invitation);
  for (const bad of [null, "", "#", `#${invitation.token}`, `${url.hash}0`, `#//evil.test/${invitation.orgId}.${invitation.token}`]) expect(readInvitation(bad)).toBeNull();
});

test("signing in goes back to the invitation, at a fixed address, and otherwise where it did before", async () => {
  tab();
  expect(await resolvePostAuthDestination(client)).toMatch(/^\/orgs\/mine\//);
  keepInvitation(invitation);
  expect(await resolvePostAuthDestination(client)).toBe("/join");
  // What is kept is only ever an invitation, whatever is put there.
  window.sessionStorage.setItem("pixelroll.next.invitation", "https://evil.test");
  expect(await resolvePostAuthDestination(client)).toMatch(/^\/orgs\/mine\//);
  keepInvitation(null);
  expect(await resolvePostAuthDestination(client)).toMatch(/^\/orgs\/mine\//);
});

test("nobody is offered a role above their own, nor somebody above them", () => {
  expect([givable("member"), givable("admin"), givable("owner")]).toEqual([[], ["member", "admin"], ["member", "admin", "owner"]]);
  expect([mayManage("admin", "owner"), mayManage("admin", "admin"), mayManage("member", "member"), mayManage("owner", "owner")]).toEqual([false, true, false, true]);
  const of = (...roles: string[]) => roleOf({ roles: roles.map((role) => ({ role, scopeKind: "organization" })) } as PublicMember);
  expect([of("builder"), of("viewer"), of("builder", "admin"), of("owner")]).toEqual(["member", "member", "admin", "owner"]);
});

import { route } from "@membership-worker/router";
import type { Env } from "@membership-worker/env";
import { createSqlExecutor } from "@saas/db/d1";
import { manifest } from "@saas/db/manifest";
import { createMembershipRepository } from "@saas/db/membership";
import { getPlanDefinition } from "../../../apps/billing-worker/src/plan-catalog";
import { route as policy } from "../../../apps/policy-worker/src/router";
import { d1 } from "../../photos-worker/src/d1-sqlite";

// Invitations as they are answered live: the worker's own router on the SQLite
// D1 runs, with the real rules of who may do what, across two workspaces.

const hex = (n: number) => String(n).padStart(32, "0");
const uuid = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
const user = (n: number) => ({ id: `usr_${hex(n)}`, email: `person${n}@example.com` });
const [ANNA, BEN, CHLOE, DEV, EVE] = [user(1), user(2), user(3), user(4), user(5)];
type Who = ReturnType<typeof user>;

async function world(limit: number | null = 5) {
  const db = d1(manifest as never);
  const mails: unknown[] = [];
  const devices = { asked: [] as string[], down: false };
  const photos = { asked: [] as string[], down: false };
  const env = {
    ENVIRONMENT: "test", SOLO_MODE: "true", PLATFORM_DB: db,
    POLICY_WORKER: { fetch: (u: string, i?: RequestInit) => policy(new Request(u, i), { ENVIRONMENT: "test" } as never) },
    BILLING_WORKER: { fetch: async () => Response.json({ data: { orgId: "org_any", allowed: true, reason: "enabled", entitlementKey: "limit.members", limitValue: limit, valueType: "quantity", enabled: true }, meta: { requestId: "r", cursor: null } }) },
    PHOTOS_WORKER: {
      fetch: async (u: string, i?: RequestInit) => {
        const internal = new Headers(i?.headers).get("x-internal-actor");
        photos.asked.push(`${i?.method ?? "GET"} ${new URL(u).pathname} ${internal}`);
        return photos.down ? new Response("no", { status: 503 }) : Response.json({ data: { links: 1, partners: 0, ownAlbums: 2, libraries: [] } });
      },
    },
    IMMICH_GATEWAY_WORKER: { fetch: async (u: string, i?: RequestInit) => (devices.asked.push(`${i?.method} ${u}`), devices.down ? new Response("no", { status: 503 }) : Response.json({ data: {} })) },
    NOTIFICATIONS_WORKER: { fetch: async (...a: unknown[]) => (mails.push(a), Response.json({ data: {} })) },
  } as unknown as Env;
  for (const [i, u] of [ANNA, BEN, CHLOE, DEV, EVE].entries()) {
    await db.prepare("INSERT INTO identity_users (id, email, email_lower, display_name) VALUES (?, ?, ?, ?)").bind(uuid(u.id.slice(4)), u.email, u.email, ["Anna", "Ben", null, "dev@example.com", "Eve"][i]).run();
  }
  const call = async (who: Who, method: string, path: string, body?: unknown) => {
    const res = await route(new Request(`https://membership.internal/v1/organizations${path}`, { method, headers: { "content-type": "application/json", "x-actor-subject-id": who.id, "x-actor-subject-type": "user", "x-actor-email": who.email }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
    const j = (await res.json()) as { data?: never; error?: { code: string; message: string } };
    return { status: res.status, data: j.data as unknown as Record<string, never> & any, error: j.error, headers: res.headers };
  };
  const workspace = async (who: Who, name: string) => (await call(who, "POST", "", { name })).data.organization.id as string;
  const home = await workspace(ANNA, "Home");
  const bens = await workspace(BEN, "Bens");
  const invite = async (by: Who, org: string, body: object = { role: "builder" }) => call(by, "POST", `/${org}/invitations`, body);
  const join = (who: Who, org: string, token: string) => call(who, "POST", `/${org}/invitations/accept`, { token });
  const members = async (who: Who, org: string) => (await call(who, "GET", `/${org}/members`)).data?.members as { id: string; subjectId: string; displayName: string | null; roles: { role: string }[] }[];
  const memberOf = async (org: string, who: Who, as: Who = ANNA) => (await members(as, org)).find((m) => m.subjectId === who.id)!;
  const letIn = async (who: Who, role = "builder", org = home, by: Who = ANNA) => join(who, org, (await invite(by, org, { role })).data.token);
  const orgs = async (who: Who) => ((await call(who, "GET", "")).data.organizations as { id: string }[]).map((o) => o.id);
  return { db, env, mails, photos, devices, call, home, bens, invite, join, members, memberOf, letIn, orgs };
}

describe("an invitation", () => {
  test("is a link that lets one person in, once; only its hash is kept, and no mail is sent", async () => {
    const w = await world();
    const made = await w.invite(ANNA, w.home);
    expect(made.status).toBe(201);
    expect(made.headers.get("cache-control")).toBe("no-store");
    const { token } = made.data;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const kept = await w.db.prepare("SELECT * FROM membership_organization_invitations").all();
    expect(JSON.stringify(kept.results)).not.toContain(token);
    const audit = await w.db.prepare("SELECT * FROM events_event_log").all();
    expect(audit.results.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit.results)).not.toContain(token);

    const look = await w.call(CHLOE, "POST", `/${w.home}/invitations/preview`, { token });
    expect(look.data).toMatchObject({ organization: { id: w.home, name: "Home" }, role: "builder", alreadyMember: false });
    expect((await w.join(CHLOE, w.home, token)).status).toBe(200);
    expect(await w.orgs(CHLOE)).toEqual([w.home]);
    expect((await w.join(DEV, w.home, token)).status).toBe(404);
    expect(w.mails).toEqual([]);
  });

  test("wrong, used, over, cancelled, for another address, or for another workspace: one answer", async () => {
    const w = await world(null);
    const used = (await w.invite(ANNA, w.home)).data.token;
    await w.join(CHLOE, w.home, used);
    const over = (await w.invite(ANNA, w.home)).data;
    await w.db.prepare("UPDATE membership_organization_invitations SET expires_at = '2020-01-01T00:00:00.000Z' WHERE status = 'pending'").run();
    const cancelled = (await w.invite(ANNA, w.home)).data;
    expect((await w.call(ANNA, "DELETE", `/${w.home}/invitations/${cancelled.invitation.id}`)).status).toBe(200);
    const others = (await w.invite(ANNA, w.home, { role: "builder", email: EVE.email })).data.token;
    const elsewhere = (await w.invite(BEN, w.bens)).data.token;
    const answers = new Set<string>();
    for (const token of [used, over.token, cancelled.token, others, elsewhere, "0".repeat(64), "short", "", null, 7]) {
      for (const how of ["accept", "preview"]) {
        const r = await w.call(DEV, "POST", `/${w.home}/invitations/${how}`, { token });
        answers.add(`${r.status} ${r.error?.code} ${r.error?.message}`);
      }
    }
    expect([...answers]).toEqual(["404 not_found Invitation not found"]);
    expect(await w.orgs(DEV)).toEqual([]);
    expect((await w.join(EVE, w.home, others)).status).toBe(200);
  });

  test("two people with one link: one gets in", async () => {
    const w = await world();
    const { token } = (await w.invite(ANNA, w.home)).data;
    const both = await Promise.all([w.join(CHLOE, w.home, token), w.join(DEV, w.home, token)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await w.members(ANNA, w.home)).toHaveLength(2);
  });

  test("ends with the place of whoever made it", async () => {
    const w = await world();
    await w.letIn(CHLOE, "admin");
    const { token } = (await w.invite(CHLOE, w.home)).data;
    await w.call(ANNA, "DELETE", `/${w.home}/members/${(await w.memberOf(w.home, CHLOE)).id}`);
    expect((await w.join(DEV, w.home, token)).status).toBe(404);
  });

  test("somebody who is in already does not use it up, nor gain a role by it", async () => {
    const w = await world();
    await w.letIn(CHLOE, "builder");
    const { token } = (await w.invite(ANNA, w.home, { role: "admin" })).data;
    expect((await w.call(CHLOE, "POST", `/${w.home}/invitations/preview`, { token })).data.alreadyMember).toBe(true);
    expect((await w.join(CHLOE, w.home, token)).status).toBe(409);
    expect((await w.memberOf(w.home, CHLOE)).roles.map((r) => r.role)).toEqual(["builder"]);
    expect((await w.join(DEV, w.home, token)).status).toBe(200);
  });

  test("counts to the plan's number of people while it is open", async () => {
    const w = await world(3);
    await w.letIn(CHLOE);
    const open = await w.invite(ANNA, w.home);
    expect(open.status).toBe(201);
    expect((await w.invite(ANNA, w.home)).status).toBe(412);
    await w.call(ANNA, "DELETE", `/${w.home}/invitations/${open.data.invitation.id}`);
    expect((await w.invite(ANNA, w.home)).status).toBe(201);
  });
});

test("the Free plan has room for six: the sixth gets in, and there is no seventh", async () => {
  const w = await world(getPlanDefinition("free")!.entitlements.find((e) => e.entitlementKey === "limit.members")!.limitValue);
  for (const who of [BEN, CHLOE, DEV, EVE]) expect((await w.letIn(who)).status).toBe(200);
  const sixth = await w.invite(ANNA, w.home);
  expect(sixth.status).toBe(201);
  // Taken already, by an invitation that is still open.
  expect(await w.invite(ANNA, w.home)).toMatchObject({ status: 412, error: { message: expect.stringContaining("limit") } });
  expect((await w.join(user(6), w.home, sixth.data.token)).status).toBe(200);
  expect(await w.members(ANNA, w.home)).toHaveLength(6);
  expect((await w.invite(ANNA, w.home)).status).toBe(412);
});

describe("who may do what", () => {
  test("only an owner or admin invites, sees invitations or cancels them, and only in their own workspace", async () => {
    const w = await world();
    const { invitation } = (await w.invite(ANNA, w.home)).data;
    await w.letIn(CHLOE, "builder");
    for (const who of [CHLOE, BEN]) {
      expect((await w.invite(who, w.home)).status).toBe(404);
      expect((await w.call(who, "GET", `/${w.home}/invitations`)).status).toBe(404);
      expect((await w.call(who, "DELETE", `/${w.home}/invitations/${invitation.id}`)).status).toBe(404);
    }
    expect((await w.call(BEN, "DELETE", `/${w.bens}/invitations/${invitation.id}`)).status).toBe(404);
    expect((await w.call(BEN, "GET", `/${w.home}/members`)).status).toBe(404);
  });

  test("an admin makes nobody an owner, themselves included, and does not touch one", async () => {
    const w = await world();
    await w.letIn(CHLOE, "admin");
    await w.letIn(DEV, "builder");
    const [anna, chloe, dev] = [await w.memberOf(w.home, ANNA), await w.memberOf(w.home, CHLOE), await w.memberOf(w.home, DEV)];
    expect((await w.invite(CHLOE, w.home, { role: "owner" })).status).toBe(403);
    for (const [m, role] of [[chloe, "owner"], [dev, "owner"], [anna, "viewer"]] as const) expect((await w.call(CHLOE, "PATCH", `/${w.home}/members/${m.id}`, { role })).status).toBe(403);
    expect((await w.call(CHLOE, "DELETE", `/${w.home}/members/${anna.id}`)).status).toBe(403);
    expect((await w.call(CHLOE, "PATCH", `/${w.home}/members/${dev.id}`, { role: "admin" })).status).toBe(200);
    expect((await w.call(DEV, "DELETE", `/${w.home}/members/${chloe.id}`)).status).toBe(200);
  });

  test("members see each other's names and never an address", async () => {
    const w = await world();
    await w.letIn(CHLOE, "viewer");
    await w.letIn(DEV, "builder");
    const seen = await w.members(CHLOE, w.home);
    expect(Object.fromEntries(seen.map((m) => [m.subjectId, m.displayName]))).toEqual({ [ANNA.id]: "Anna", [CHLOE.id]: null, [DEV.id]: null });
    expect(JSON.stringify(seen)).not.toContain("@");
  });
});

describe("going", () => {
  test("anybody can leave; the last owner cannot, nor be removed or made less", async () => {
    const w = await world();
    await w.letIn(CHLOE);
    const [anna, chloe] = [await w.memberOf(w.home, ANNA), await w.memberOf(w.home, CHLOE)];
    expect((await w.call(ANNA, "DELETE", `/${w.home}/members/${anna.id}`)).status).toBe(422);
    expect((await w.call(ANNA, "PATCH", `/${w.home}/members/${anna.id}`, { role: "admin" })).status).toBe(422);
    expect((await w.call(CHLOE, "DELETE", `/${w.home}/members/${chloe.id}`)).status).toBe(200);
    expect(await w.orgs(CHLOE)).toEqual([]);
    expect((await w.call(CHLOE, "GET", `/${w.home}/members`)).status).toBe(404);
  });

  test("two owners who leave at the same moment leave one behind", async () => {
    const w = await world();
    await w.letIn(CHLOE, "owner");
    const [anna, chloe] = [await w.memberOf(w.home, ANNA), await w.memberOf(w.home, CHLOE)];
    await Promise.all([w.call(ANNA, "DELETE", `/${w.home}/members/${anna.id}`), w.call(CHLOE, "DELETE", `/${w.home}/members/${chloe.id}`)]);
    const left = await w.db.prepare("SELECT count(*) AS n FROM membership_role_assignments r JOIN membership_organization_members m ON m.org_id = r.org_id AND m.subject_id = r.subject_id AND m.status = 'active' WHERE r.org_id = ? AND r.role = 'owner' AND r.revoked_at IS NULL").bind(uuid(w.home.slice(4))).first<{ n: number }>();
    expect(left!.n).toBe(1);
  });

  test("whoever is removed has nothing left of it at once, and can be invited again to just what the new link says", async () => {
    const w = await world();
    await w.letIn(CHLOE, "admin");
    const place = async (who: Who) => ((await (await route(new Request("https://membership.internal/v1/internal/membership/authorization-context", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subject: { type: "user", id: who.id }, orgId: uuid(w.home.slice(4)) }) }), w.env)).json()) as { data: { member?: string } }).data.member;
    const facts = async () => ((await (await route(new Request("https://membership.internal/v1/internal/membership/authorization-context", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subject: { type: "user", id: CHLOE.id }, orgId: uuid(w.home.slice(4)) }) }), w.env)).json()) as { data: { memberships: { role: string }[] } }).data.memberships.map((m) => m.role);
    expect(await facts()).toEqual(["admin"]);
    await w.call(ANNA, "DELETE", `/${w.home}/members/${(await w.memberOf(w.home, CHLOE)).id}`);
    expect(await facts()).toEqual([]);
    expect([await place(CHLOE), await place(DEV), await place(ANNA)]).toEqual(["removed", "never", "active"]);
    expect((await w.letIn(CHLOE, "viewer")).status).toBe(200);
    expect(await facts()).toEqual(["viewer"]);
  });

  test("being let into a workspace is no way to make a second one", async () => {
    const w = await world();
    await w.letIn(BEN);
    expect((await w.orgs(BEN)).sort()).toEqual([w.home, w.bens].sort());
    expect((await w.call(BEN, "POST", "", { name: "Another" })).status).toBe(403);
  });

  const ended = (w: { home: string }, who: Who) => `POST /v1/internal/organizations/${w.home}/members/${who.id}:ended membership-worker`;

  test("what they shared ends with it; if that fails they are out all the same, and not in again before it is done", async () => {
    const w = await world();
    await w.letIn(CHLOE);
    w.photos.asked = [];
    w.photos.down = true;
    expect((await w.call(ANNA, "DELETE", `/${w.home}/members/${(await w.memberOf(w.home, CHLOE)).id}`)).status).toBe(200);
    expect(w.photos.asked).toEqual([ended(w, CHLOE), ended(w, CHLOE), ended(w, CHLOE)]);
    expect(await w.orgs(CHLOE)).toEqual([]);
    const { token } = (await w.invite(ANNA, w.home)).data;
    expect((await w.join(CHLOE, w.home, token)).status).toBe(503);
    expect(await w.orgs(CHLOE)).toEqual([]);
    w.photos.down = false;
    w.photos.asked = [];
    expect((await w.join(CHLOE, w.home, token)).status).toBe(200);
    expect(w.photos.asked).toEqual([ended(w, CHLOE)]);
  });

  test("their devices' sessions end with it, and one of the two failing is enough to wait with a new start", async () => {
    const w = await world();
    await w.letIn(CHLOE);
    w.devices.asked = [];
    await w.call(ANNA, "DELETE", `/${w.home}/members/${(await w.memberOf(w.home, CHLOE)).id}`);
    expect(w.devices.asked).toEqual([`POST https://immich-gateway.internal/v1/internal/organizations/${w.home}/members/${CHLOE.id}:ended`]);
    w.devices.down = true;
    const { token } = (await w.invite(ANNA, w.home)).data;
    expect((await w.join(CHLOE, w.home, token)).status).toBe(503);
    w.devices.down = false;
    expect((await w.join(CHLOE, w.home, token)).status).toBe(200);
  });

  test("nobody ends a member's sharing with a link that does not let them in", async () => {
    const w = await world();
    await w.letIn(CHLOE);
    w.photos.asked = [];
    await w.join(CHLOE, w.home, "0".repeat(64));
    await w.join(CHLOE, w.home, (await w.invite(ANNA, w.home)).data.token);
    expect(w.photos.asked).toEqual([]);
  });

  test("what would end is said to the person and to whoever may remove them", async () => {
    const w = await world();
    await w.letIn(CHLOE);
    await w.letIn(DEV);
    const { id } = await w.memberOf(w.home, CHLOE);
    for (const who of [ANNA, CHLOE]) expect((await w.call(who, "GET", `/${w.home}/members/${id}/sharing`)).data).toMatchObject({ links: 1, ownAlbums: 2 });
    for (const who of [DEV, BEN]) expect((await w.call(who, "GET", `/${w.home}/members/${id}/sharing`)).status).toBe(404);
  });
});

describe("two things at the same moment", () => {
  const repoOf = (w: { db: D1Database }) => createMembershipRepository(createSqlExecutor(w.db as never));
  const org = (w: { home: string }) => uuid(w.home.slice(4)) as never;
  const memberId = async (w: Awaited<ReturnType<typeof world>>, who: Who) => uuid((await w.memberOf(w.home, who)).id.slice(4));

  test("many people with one link, in the same millisecond: one gets in, and only they have a role", async () => {
    const w = await world();
    const { token } = (await w.invite(ANNA, w.home, { role: "admin" })).data;
    const tokenHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const acceptedAt = new Date();
    const all = await Promise.all([BEN, CHLOE, DEV, EVE].map((p) => repoOf(w).acceptInvitation({ tokenHash, orgId: org(w), emailLower: p.email, memberId: crypto.randomUUID(), roleAssignmentId: crypto.randomUUID(), subjectId: p.id, subjectType: "user", acceptedAt })));
    expect(all.filter((r) => r.ok)).toHaveLength(1);
    const roles = await w.db.prepare("SELECT subject_id FROM membership_role_assignments WHERE org_id = ? AND revoked_at IS NULL").bind(org(w)).all();
    expect(roles.results).toHaveLength(2);
    expect(await w.members(ANNA, w.home)).toHaveLength(2);
  });

  test("a role given to somebody who was removed a moment before gives them nothing", async () => {
    const w = await world();
    await w.letIn(CHLOE, "builder");
    const id = await memberId(w, CHLOE);
    const repo = repoOf(w);
    await repo.removeMember(org(w), id, new Date(), ANNA.id);
    expect(await repo.changeMemberRole({ id: crypto.randomUUID(), orgId: org(w), memberId: id, role: "admin", by: ANNA.id, at: new Date() })).toMatchObject({ ok: false, error: { kind: "conflict" } });
    // Nor would one that had got there by any other way.
    await repo.createRoleAssignment({ id: crypto.randomUUID(), orgId: org(w), subjectId: CHLOE.id, subjectType: "user", role: "admin", scopeKind: "organization", createdAt: new Date() });
    expect(await repo.listRoleAssignments(org(w), CHLOE.id)).toEqual({ ok: true, value: [] });
    expect((await w.call(CHLOE, "GET", `/${w.home}/members`)).status).toBe(404);
  });

  test("what somebody may do is asked again where it is written", async () => {
    const w = await world();
    await w.letIn(CHLOE, "admin");
    await w.letIn(DEV, "builder");
    const repo = repoOf(w);
    const [anna, chloe, dev] = [await memberId(w, ANNA), await memberId(w, CHLOE), await memberId(w, DEV)];
    const give = (to: string, role: string, by: Who) => repo.changeMemberRole({ id: crypto.randomUUID(), orgId: org(w), memberId: to, role, by: by.id, at: new Date() });
    // An admin, about somebody who has just become an owner.
    expect((await give(dev, "owner", ANNA)).ok).toBe(true);
    expect((await give(dev, "viewer", CHLOE)).ok).toBe(false);
    expect((await repo.removeMember(org(w), dev, new Date(), CHLOE.id)).ok).toBe(false);
    // An admin who has just been made a builder.
    expect((await give(chloe, "builder", ANNA)).ok).toBe(true);
    expect((await give(chloe, "admin", CHLOE)).ok).toBe(false);
    expect((await repo.removeMember(org(w), anna, new Date(), CHLOE.id)).ok).toBe(false);
    // Two owners who make each other less: one stays.
    await Promise.all([give(anna, "admin", DEV), give(dev, "admin", ANNA)]);
    const roles = (await w.members(CHLOE, w.home)).map((m) => m.roles.map((r) => r.role));
    expect(roles.flat().sort()).toEqual(["admin", "builder", "owner"]);
    expect(roles.every((r) => r.length === 1)).toBe(true);
  });

  test("invitations made at once do not go past the plan's number of people", async () => {
    const w = await world(3);
    const all = await Promise.all(Array.from({ length: 8 }, () => w.invite(ANNA, w.home)));
    expect(all.map((r) => r.status).sort()).toEqual([201, 201, 412, 412, 412, 412, 412, 412]);
  });

  test("somebody who comes back is not let in while it cannot be read what ended", async () => {
    const w = await world();
    const { token } = (await w.invite(ANNA, w.home)).data;
    const prepare = w.db.prepare.bind(w.db);
    w.photos.asked = [];
    (w.db as { prepare: unknown }).prepare = (sql: string) => {
      if (sql.includes("AS member")) throw new Error("D1_ERROR: try again");
      return prepare(sql);
    };
    expect((await w.join(CHLOE, w.home, token)).status).toBe(503);
    (w.db as { prepare: unknown }).prepare = prepare;
    expect(await w.orgs(CHLOE)).toEqual([]);
    expect((await w.join(CHLOE, w.home, token)).status).toBe(200);
    expect(w.photos.asked).toHaveLength(1);
  });
});

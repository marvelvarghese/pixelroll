import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { closeAccount, endingWorkspace, erasePerson, eraseWorkspace, leavingWorkspace, noteDeletion, noteWorkspace, stuckDeletions, takeDeletion, workspacesOf, workspacesOfDeletion } from "@saas/db/erasure";

// Who may be deleted, and what a Worker may take away for it.

const ROOT = new URL("../../../packages/db/src/migrations/", import.meta.url);
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const pub = (u: string) => `usr_${u.replaceAll("-", "")}`;
const [ANA, BEN, CY] = [id(1), id(2), id(3)];
const NOW = new Date("2026-12-24T12:00:00.000Z");
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

function world() {
  const db = new DatabaseSync(":memory:");
  for (const d of readdirSync(ROOT).filter((x) => /^\d/.test(x)).sort()) db.exec(readFileSync(new URL(`${d}/up.sql`, ROOT), "utf8"));
  const one = (sql: string) => { let b: unknown[] = []; const s = { bind: (...v: unknown[]) => ((b = v), s), all: async () => ({ results: db.prepare(sql).all(...(b as never[])), success: true }) }; return s; };
  const batch = async (list: { all(): Promise<unknown> }[]) => {
    db.exec("BEGIN");
    try { const out = []; for (const x of list) out.push(await x.all()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  const x = createSqlExecutor({ prepare: one, batch } as unknown as D1Binding);
  const at = NOW.toISOString();
  const run = (sql: string, ...v: unknown[]) => void db.prepare(sql).run(...(v as never[]));
  const get = <T>(sql: string, ...v: unknown[]) => db.prepare(sql).all(...(v as never[])) as T[];
  for (const [u, name] of [[ANA, "ana"], [BEN, "ben"], [CY, "cy"]] as const) run("INSERT INTO identity_users (id, email, email_lower, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", u, `${name}@example.com`, `${name}@example.com`, at, at);
  let n = 0;
  const org = (name: string, people: Record<string, string>, parent: string | null = null) => {
    const o = `org-${name}`;
    run("INSERT INTO membership_organizations (id, name, slug, slug_lower, created_at, updated_at, parent_org_id) VALUES (?, ?, ?, ?, ?, ?, ?)", o, name, name, name, at, at, parent);
    for (const [u, role] of Object.entries(people)) join(o, u, role);
    return o;
  };
  const join = (o: string, u: string, role: string) => {
    run("INSERT INTO membership_organization_members (id, org_id, subject_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", `m${++n}`, o, pub(u), at, at);
    run("INSERT INTO membership_role_assignments (id, org_id, subject_id, role, created_at) VALUES (?, ?, ?, ?, ?)", `r${n}`, o, pub(u), role, at);
  };
  const close = (u: string, v: { files?: "keep" | "delete"; undoDays?: number; id?: string } = {}) => closeAccount(x, { id: v.id ?? `del-${u[0]}`, userId: u, files: v.files ?? "keep", now: NOW, undoDays: v.undoDays ?? 0 });
  /** Everything there is, to say that nothing changed. */
  const all = () => JSON.stringify(get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => get(`SELECT * FROM ${t.name}`)));
  return { x, run, get, org, join, close, all };
}

describe("closing an account", () => {
  it("is refused while others are in a workspace that only this person owns; nothing at all changes", async () => {
    const w = world();
    w.org("alone", { [ANA]: "owner" });
    const shared = w.org("family", { [ANA]: "owner", [BEN]: "admin" });
    expect((await workspacesOf(w.x, ANA)).map((o) => [o.name, o.what, o.people]).sort()).toEqual([["alone", "ends", 0], ["family", "hand_over", 1]]);
    const before = w.all();
    expect(await w.close(ANA)).toBe(false);
    expect(w.all()).toBe(before);

    // Handed over: now it goes on.
    w.run("UPDATE membership_role_assignments SET role = 'owner' WHERE org_id = ? AND subject_id = ?", shared, pub(BEN));
    expect((await workspacesOf(w.x, ANA)).map((o) => [o.name, o.what]).sort()).toEqual([["alone", "ends"], ["family", "goes_on"]]);
    expect(await w.close(ANA)).toBe(true);
    expect((await workspacesOfDeletion(w.x, "del-1")).map((o) => [o.orgId, o.ends])).toEqual([["org-alone", true], ["org-family", false]]);
  });

  it("an owner who has left, or whose role has ended, is no owner to hand over to", async () => {
    for (const gone of ["UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?", "UPDATE membership_role_assignments SET revoked_at = 'x' WHERE subject_id = ?"]) {
      const w = world();
      w.org("family", { [ANA]: "owner", [BEN]: "owner", [CY]: "viewer" });
      w.run(gone, pub(BEN));
      expect(await w.close(ANA)).toBe(false);
    }
  });

  it("is refused while a workspace of others is paid for by one that would end", async () => {
    const w = world();
    const payer = w.org("payer", { [ANA]: "owner" });
    w.org("theirs", { [BEN]: "owner" }, payer);
    expect((await workspacesOf(w.x, ANA)).map((o) => [o.name, o.what])).toEqual([["payer", "hand_over"]]);
    expect(await w.close(ANA)).toBe(false);
  });

  it("ends every way in at once, for this person only", async () => {
    const w = world();
    const [alone, family] = [w.org("alone", { [ANA]: "owner" }), w.org("family", { [BEN]: "owner", [ANA]: "admin" })];
    const at = NOW.toISOString();
    w.run("INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at) VALUES ('sp', ?, 'sp_1', 'service_principal', 'x', 'x')", alone);
    for (const u of [ANA, BEN]) {
      w.run("INSERT INTO identity_sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)", `s${u[0]}`, u, `h${u[0]}`, later(1).toISOString(), at);
      w.run("INSERT INTO identity_devices (id, user_id, name, kind, family_hash, renewal_hash, created_at, last_used_at) VALUES (?, ?, 'p', 'android', ?, ?, ?, ?)", `d${u[0]}`, u, `f${u[0]}`, `r${u[0]}`, at, at);
      w.run("INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, invited_by, expires_at, created_at) VALUES (?, ?, 'x@example.com', 'x@example.com', 'viewer', ?, ?, ?, ?)", `i${u[0]}`, family, `t${u[0]}`, pub(u), later(1).toISOString(), at);
    }
    expect(await w.close(ANA)).toBe(true);
    expect(w.get("SELECT id, status FROM identity_users ORDER BY id")).toEqual([{ id: ANA, status: "deleted" }, { id: BEN, status: "active" }, { id: CY, status: "active" }]);
    expect(w.get("SELECT id FROM identity_sessions WHERE revoked_at IS NULL")).toEqual([{ id: "s2" }]);
    expect(w.get("SELECT id FROM identity_devices WHERE revoked_at IS NULL")).toEqual([{ id: "d2" }]);
    expect(w.get("SELECT id FROM membership_organization_invitations WHERE status = 'pending'")).toEqual([{ id: "i2" }]);
    expect(w.get("SELECT org_id, subject_id FROM membership_organization_members WHERE status = 'active'")).toEqual([{ org_id: family, subject_id: pub(BEN) }]);
    expect(w.get("SELECT org_id, subject_id FROM membership_role_assignments WHERE revoked_at IS NULL")).toEqual([{ org_id: family, subject_id: pub(BEN) }]);
    expect(w.get("SELECT id FROM membership_organizations WHERE status = 'deleted'")).toEqual([{ id: alone }]);
    // Programs with a place in it do not keep a workspace from ending.
    expect(await endingWorkspace(w.x, alone, NOW)).not.toBeNull();
    // Once only, and never anybody who is not there.
    const before = w.all();
    expect(await w.close(ANA, { id: "again" })).toBe(false);
    expect(await w.close(id(9))).toBe(false);
    expect(w.all()).toBe(before);
  });
});

describe("what a Worker may take away", () => {
  it("only a workspace that ends, of an account that is closed, with nobody in it", async () => {
    const w = world();
    const [alone, family, bens] = [w.org("alone", { [ANA]: "owner" }), w.org("family", { [BEN]: "owner", [ANA]: "viewer" }), w.org("bens", { [BEN]: "owner" })];
    expect(await endingWorkspace(w.x, alone, NOW)).toBeNull();
    await w.close(ANA, { files: "delete" });
    expect(await endingWorkspace(w.x, alone, NOW)).toMatchObject({ orgId: alone, ends: true, files: "delete", filesLeft: 0 });
    for (const o of [family, bens, "org-none"]) expect(await endingWorkspace(w.x, o, NOW)).toBeNull();
    // What a person had in one that goes on: theirs, and nobody else's.
    for (const u of [ANA, pub(ANA)]) expect(await leavingWorkspace(w.x, family, u, NOW)).toMatchObject({ orgId: family, ends: false });
    for (const [o, u] of [[family, pub(BEN)], [alone, pub(ANA)], [bens, pub(BEN)]] as const) expect(await leavingWorkspace(w.x, o, u, NOW)).toBeNull();
    // Somebody is in it after all, however that came about.
    w.join(alone, CY, "viewer");
    expect(await endingWorkspace(w.x, alone, NOW)).toBeNull();
  });

  it("where a person was before is cleared too, and is not spoken of", async () => {
    const w = world();
    const before = w.org("before", { [BEN]: "owner", [ANA]: "viewer" });
    const gone = w.org("gone", { [CY]: "owner", [ANA]: "viewer" });
    w.run("UPDATE membership_organization_members SET status = 'removed' WHERE subject_id = ?", pub(ANA));
    await w.close(CY);
    expect(await workspacesOf(w.x, ANA)).toEqual([]);
    expect(await w.close(ANA)).toBe(true);
    // The one that ends with Cy is Cy's to see to.
    expect((await workspacesOfDeletion(w.x, "del-1")).map((o) => [o.orgId, o.ends])).toEqual([[before, false]]);
    expect(await leavingWorkspace(w.x, before, pub(ANA), NOW)).not.toBeNull();
    expect(await endingWorkspace(w.x, gone, NOW)).not.toBeNull();
  });

  it("one that only waits is seen as well, when it takes longer than anything is waited for", async () => {
    const w = world();
    await w.close(ANA);
    expect([await stuckDeletions(w.x, later(9)), await stuckDeletions(w.x, later(11))]).toEqual([0, 1]);
  });

  it("nothing before the time to think again is over", async () => {
    const w = world();
    const alone = w.org("alone", { [ANA]: "owner" });
    await w.close(ANA, { undoDays: 7 });
    expect([await takeDeletion(w.x, later(6), 1), await endingWorkspace(w.x, alone, later(6))]).toEqual([null, null]);
    expect(await endingWorkspace(w.x, alone, later(8))).not.toBeNull();
    expect(await takeDeletion(w.x, later(8), 1)).toMatchObject({ userId: ANA });
  });

  it("one run at a time; one that is stuck is seen, and still tried", async () => {
    const w = world();
    w.org("alone", { [ANA]: "owner" });
    await w.close(ANA);
    expect(await takeDeletion(w.x, NOW, 60_000)).toMatchObject({ id: "del-1", attempts: 0 });
    expect(await takeDeletion(w.x, NOW, 60_000)).toBeNull();
    await noteDeletion(w.x, "del-1", { state: "stuck", attempts: 10, nextAt: later(1), problem: "photos" });
    expect(await stuckDeletions(w.x)).toBe(1);
    expect(await takeDeletion(w.x, NOW, 60_000)).toBeNull();
    expect(await takeDeletion(w.x, later(1), 60_000)).toMatchObject({ state: "stuck", attempts: 10, problem: "photos" });
  });

  it("when it is over, what is left says that there was one, not whose", async () => {
    const w = world();
    const alone = w.org("alone", { [ANA]: "owner" });
    await w.close(ANA);
    const [one] = await workspacesOfDeletion(w.x, "del-1");
    await noteWorkspace(w.x, one!, { filesLeft: 3 });
    await noteWorkspace(w.x, one!, { doneAt: NOW });
    expect((await workspacesOfDeletion(w.x, "del-1"))[0]).toMatchObject({ filesLeft: 3, doneAt: NOW.toISOString() });
    await eraseWorkspace(w.x, alone);
    await erasePerson(w.x, ANA);
    expect(w.get("SELECT user_id, state FROM identity_deletions")).toEqual([{ user_id: "deleted:del-1", state: "done" }]);
    expect(w.all()).not.toMatch(/ana@|11111111-1111-4111-8111|org-alone/);
    expect(await takeDeletion(w.x, later(9), 1)).toBeNull();
    // The address is free: whoever has it can begin anew.
    w.run("INSERT INTO identity_users (id, email, email_lower, created_at, updated_at) VALUES (?, 'ana@example.com', 'ana@example.com', 'x', 'x')", id(4));
  });
});

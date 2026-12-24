/// <reference types="@cloudflare/workers-types" />
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Env } from "../../../apps/identity-worker/src/env";
import { route } from "../../../apps/identity-worker/src/router";
import { runDeletions, scheduledDeletions, STUCK_AFTER } from "../../../apps/identity-worker/src/services/deletion";

// Deleting an account (PXN-2), through the worker's own router and its cron, on
// the real schema. The other Workers are played: what they do with their own is
// in their own tests (tests/photos-worker/src/account-deleted.test.ts).

const ROOT = new URL("../../../packages/db/src/migrations/", import.meta.url);
const realNow = Date.now;
let ahead = 0;
const pass = (ms: number) => void ((ahead += ms), (Date.now = () => realNow() + ahead));
/** `new Date()` goes with the test's clock too. */
const RealDate = Date;
beforeEach(() => {
  ahead = 0;
  globalThis.Date = class extends RealDate {
    constructor(...a: unknown[]) {
      super(...((a.length ? a : [realNow() + ahead]) as []));
    }
    static now() { return realNow() + ahead; }
  } as DateConstructor;
});
afterEach(() => { globalThis.Date = RealDate; Date.now = realNow; console.error = realError; });
const realError = console.error;
/** What would be in the log. */
const quiet = (): string[] => { const said: string[] = []; console.error = (...a: unknown[]) => void said.push(a.map(String).join(" ")); return said; };
const MIN = 60_000;
const DAY = 86_400_000;

type Answer = { done: boolean; soon?: boolean } | number;
function world(over: Record<string, unknown> = {}) {
  const db = new DatabaseSync(":memory:");
  for (const d of readdirSync(ROOT).filter((x) => /^\d/.test(x)).sort()) db.exec(readFileSync(new URL(`${d}/up.sql`, ROOT), "utf8"));
  const prepare = (sql: string) => { let b: unknown[] = []; const s = { bind: (...v: unknown[]) => ((b = v), s), all: async () => ({ results: db.prepare(sql).all(...(b as never[])), success: true }) }; return s; };
  const batch = async (l: { all(): Promise<unknown> }[]) => { db.exec("BEGIN"); try { const out = []; for (const x of l) out.push(await x.all()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  const calls: string[] = [];
  /** What each Worker answers, by its name; a number is a status. */
  const says: Record<string, (path: string) => Answer> = {};
  const worker = (name: string) => ({
    fetch: async (u: string, init?: RequestInit) => {
      const path = new URL(u).pathname;
      calls.push(`${name} ${path.split(/\/(?:organizations|storage-grants)\//)[1]}`);
      expect(new Headers(init?.headers).get("x-internal-actor")).toBe("identity-worker");
      const a = says[name]?.(path) ?? { done: true };
      return typeof a === "number" ? new Response("{}", { status: a }) : Response.json({ data: a });
    },
  });
  const mail: { templateKey: string; recipient: { address: string }; templateData: Record<string, unknown> }[] = [];
  let mailWorks = true;
  let atOnce = true;
  const env = {
    ENVIRONMENT: "local", DEBUG_DELIVERY: "false", ACCOUNT_DELETION: "on", PLATFORM_DB: { prepare, batch },
    INTEGRATIONS_WORKER: worker("grants"), PHOTOS_WORKER: worker("photos"), IMMICH_GATEWAY_WORKER: worker("gateway"), BILLING_WORKER: worker("billing"),
    NOTIFICATIONS_WORKER: { fetch: async (_u: string, i?: RequestInit) => (mailWorks ? (mail.push(JSON.parse(String(i?.body)) as never), Response.json({ data: { notification: { id: `n${mail.length}` } } }, { status: 201 })) : new Response("{}", { status: 500 })) },
    ...over,
  } as unknown as Env;
  const later: Promise<unknown>[] = [];
  const ask = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await route(new Request(`https://identity.internal${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, atOnce ? (w) => void later.push(w) : undefined);
    return { status: res.status, body: (await res.json()) as { data: Record<string, unknown>; error: { code: string; details: Record<string, unknown> } } };
  };
  const code = () => mail.at(-1)!.templateData.code as string;
  const start = async (email: string) => (await ask("POST", "/v1/auth/login/start", undefined, { email })).body.data.challengeId as string;
  const signIn = async (email: string, device?: unknown) => {
    const challengeId = await start(email);
    return ask("POST", "/v1/auth/login/complete", undefined, { challengeId, code: code(), ...(device ? { device } : {}) });
  };
  let n = 0;
  const get = <T>(sql: string, ...v: unknown[]) => db.prepare(sql).all(...(v as never[])) as T[];
  const org = (name: string, people: Record<string, string>) => {
    const o = `${name}0000000-1111-4111-8111-111111111111`.slice(-36);
    db.prepare("INSERT INTO membership_organizations (id, name, slug, slug_lower, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 'x')").run(o, name, name, name);
    for (const [u, role] of Object.entries(people)) {
      db.prepare("INSERT INTO membership_organization_members (id, org_id, subject_id, created_at, updated_at) VALUES (?, ?, ?, 'x', 'x')").run(`m${++n}`, o, u);
      db.prepare("INSERT INTO membership_role_assignments (id, org_id, subject_id, role, created_at) VALUES (?, ?, ?, ?, 'x')").run(`r${n}`, o, u, role);
    }
    return { id: o, pub: `org_${o.replaceAll("-", "")}` };
  };
  const person = async (email: string) => {
    const r = (await signIn(email)).body.data as { token: string; user: { id: string } };
    return { token: r.token, id: r.user.id };
  };
  const remove = async (token: string, email: string, files = "keep", also: Record<string, unknown> = {}) => {
    const c = (await ask("POST", "/v1/auth/account/deletion:code", token)).body.data as { challengeId: string };
    return ask("POST", "/v1/auth/account/deletion", token, { confirm: email, challengeId: c.challengeId, code: code(), files, ...also });
  };
  const settled = async () => void (await Promise.all(later.splice(0)));
  const words = (...w: string[]) => get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").flatMap((t) => get<Record<string, unknown>>(`SELECT * FROM ${t.name}`).flatMap((r) => Object.entries(r).filter(([, v]) => typeof v === "string" && w.some((x) => v.includes(x))).map(([k]) => `${t.name}.${k}`)));
  return { db, env, calls, says, mail, ask, start, signIn, code, get, org, person, remove, settled, words, mailWorks: (v: boolean) => void (mailWorks = v), onlyByCron: () => void (atOnce = false) };
}

describe("asking for it", () => {
  it("there is no such route where it is not turned on, and nothing is erased", async () => {
    for (const v of [undefined, "off", "true"]) {
      const w = world({ ACCOUNT_DELETION: v });
      const { token } = await w.person("ana@example.com");
      for (const [m, p] of [["GET", ""], ["POST", ""], ["POST", ":code"]] as const) expect([m, (await w.ask(m, `/v1/auth/account/deletion${p}`, token, m === "POST" ? {} : undefined)).status]).toEqual([m, 404]);
      w.db.exec("INSERT INTO identity_deletions (id, user_id, asked_at, run_after, next_at) SELECT 'd', id, 'a', 'a', 'a' FROM identity_users");
      await scheduledDeletions(w.env, new Date());
      expect([w.calls, w.get("SELECT status FROM identity_users")]).toEqual([[], [{ status: "active" }]]);
    }
  });

  it("where codes are given to whoever asks, it is for test addresses alone; only local and dev are otherwise", async () => {
    for (const [environment, email, may] of [
      ["stage", "ana@example.com", false], ["stage", "ana@pixelroll.test", true], ["stage", "Ana@PixelRoll.test", true], ["stage", "ana@pixelroll.test.example.com", false], ["stage", "ana@notpixelroll.test", false], ["stage", "ana@x.pixelroll.test", false],
      [undefined, "ana@example.com", false], ["", "ana@example.com", false], ["Local", "ana@example.com", false], ["preview", "ana@example.com", false],
      ["local", "ana@example.com", true], ["dev", "ana@example.com", true],
    ] as const) {
      const w = world({ DEBUG_DELIVERY: "true", ENVIRONMENT: environment });
      const c = (await w.ask("POST", "/v1/auth/login/start", undefined, { email })).body.data as { challengeId: string; delivery: { code: string } };
      const { token } = (await w.ask("POST", "/v1/auth/login/complete", undefined, { challengeId: c.challengeId, code: c.delivery.code })).body.data as { token: string };
      const codes = w.get<{ n: number }>("SELECT count(*) AS n FROM identity_login_challenges")[0]!.n;
      const said = [(await w.ask("GET", "/v1/auth/account/deletion", token)).status, (await w.ask("POST", "/v1/auth/account/deletion:code", token)).status, (await w.ask("POST", "/v1/auth/account/deletion", token, { confirm: email, challengeId: c.challengeId, code: c.delivery.code, files: "delete" })).status];
      expect([environment, email, said]).toEqual([environment, email, may ? [200, 200, 422] : [404, 404, 404]]);
      if (!may) expect(w.get("SELECT count(*) AS n FROM identity_login_challenges")).toEqual([{ n: codes }]);
      expect(w.get("SELECT count(*) AS n FROM identity_deletions")).toEqual([{ n: 0 }]);
    }
  });

  it("says what would go, and takes no more than exactly what is asked for", async () => {
    const w = world();
    const ana = await w.person("ana@example.com");
    const [ben, cy] = [await w.person("ben@example.com"), await w.person("cy@example.com")];
    const alone = w.org("a", { [ana.id]: "owner" });
    const family = w.org("b", { [ben.id]: "owner", [ana.id]: "viewer" });
    expect((await w.ask("GET", "/v1/auth/account/deletion")).status).toBe(401);
    w.says.photos = () => ({ storage: [{ name: "R2", files: 3, bytes: 9 }], encryptedLibraries: 1 }) as never;
    expect((await w.ask("GET", "/v1/auth/account/deletion", ana.token)).body.data).toEqual({ email: "ana@example.com", undoDays: 0, storage: [{ name: "R2", files: 3, bytes: 9 }], encryptedLibraries: 1, workspaces: expect.arrayContaining([{ id: alone.pub, slug: "a", name: "a", people: 0, what: "ends" }, { id: family.pub, slug: "b", name: "b", people: 1, what: "goes_on" }]) });
    // Only the workspace that ends is asked about; no answer is said to be none.
    expect(w.calls).toEqual([`photos ${alone.pub}:files`]);
    w.says.photos = () => 503;
    expect((await w.ask("GET", "/v1/auth/account/deletion", ana.token)).body.data).toMatchObject({ storage: null, workspaces: [{}, {}] });
    for (const also of [{ confirm: "ben@example.com" }, { files: undefined }, { files: "yes" }, { code: "12" }, { challengeId: "chl_1" }]) expect((await w.remove(ana.token, "ana@example.com", "keep", also)).status).toBe(422);
    // A code for signing in is none for this, one for this none for signing in, and another person's none at all.
    const login = await w.start("ana@example.com");
    expect((await w.ask("POST", "/v1/auth/account/deletion", ana.token, { confirm: "ana@example.com", challengeId: login, code: w.code(), files: "keep" })).body.error.code).toBe("code_wrong");
    const mine = (await w.ask("POST", "/v1/auth/account/deletion:code", ana.token)).body.data as { challengeId: string; code?: string };
    expect([w.mail.at(-1)!.templateKey, w.mail.at(-1)!.recipient.address, mine.code]).toEqual(["account.deletion_code", "ana@example.com", undefined]);
    expect((await w.ask("POST", "/v1/auth/login/complete", undefined, { challengeId: mine.challengeId, code: w.code() })).status).toBe(404);
    expect((await w.ask("POST", "/v1/auth/account/deletion", cy.token, { confirm: "cy@example.com", challengeId: mine.challengeId, code: w.code(), files: "keep" })).body.error.code).toBe("code_wrong");
    expect(w.get("SELECT status FROM identity_users WHERE status <> 'active'")).toEqual([]);
    // Without mail there is no code, and it says so.
    w.mailWorks(false);
    expect((await w.ask("POST", "/v1/auth/account/deletion:code", ana.token)).status).toBe(502);
  });

  it("is refused while a workspace of others has no other owner; the code is not used up by that", async () => {
    const w = world();
    const [ana, ben] = [await w.person("ana@example.com"), await w.person("ben@example.com")];
    const family = w.org("b", { [ana.id]: "owner", [ben.id]: "admin" });
    const c = (await w.ask("POST", "/v1/auth/account/deletion:code", ana.token)).body.data as { challengeId: string };
    const go = () => w.ask("POST", "/v1/auth/account/deletion", ana.token, { confirm: "ANA@example.com ", challengeId: c.challengeId, code: w.mail.filter((m) => m.templateKey === "account.deletion_code").at(-1)!.templateData.code, files: "delete" });
    const no = await go();
    expect([no.status, no.body.error.code, no.body.error.details]).toEqual([409, "workspace_needs_owner", { workspaces: [family.pub] }]);
    w.db.prepare("UPDATE membership_role_assignments SET role = 'owner' WHERE subject_id = ?").run(ben.id);
    expect((await go()).status).toBe(200);
  });
});

describe("a deleted account", () => {
  it("what was given at providers is taken back last, and a refusal changes nothing; closed twice at once says so", async () => {
    const w = world();
    const ana = await w.person("ana@example.com");
    const alone = w.org("a", { [ana.id]: "owner" });
    w.says.grants = () => 500;
    const codes = [];
    for (let i = 0; i < 2; i++) codes.push([((await w.ask("POST", "/v1/auth/account/deletion:code", ana.token)).body.data as { challengeId: string }).challengeId, w.code()]);
    const both = await Promise.all(codes.map(([challengeId, code]) => w.ask("POST", "/v1/auth/account/deletion", ana.token, { confirm: "ana@example.com", challengeId, code, files: "keep" })));
    expect(both.map((r) => r.status).sort()).toEqual([200, expect.any(Number)]);
    expect(both.find((r) => r.status !== 200)!.body.error.code).toMatch(/^(account_closed|code_wrong|not_found|unauthenticated)$/);
    await w.settled();
    expect(w.calls.at(-1)).toBe(`grants ${alone.pub}:ended`);
    expect(w.get("SELECT state FROM identity_deletions")).toEqual([{ state: "done" }]);
  });

  it("is closed at once, says so by its own code, and is gone when all is done; the address is free then", async () => {
    const w = world();
    const phone = (await w.signIn("ana@example.com", { name: "Ana's phone", kind: "android" })).body.data as { token: string; renewalToken: string; user: { id: string } };
    const alone = w.org("a", { [phone.user.id]: "owner" });
    // The photos take a while.
    w.says.photos = () => ({ done: false, soon: false });
    expect((await w.remove(phone.token, "ana@example.com")).status).toBe(200);
    await w.settled();
    expect((await w.ask("GET", "/v1/auth/session", phone.token)).status).toBe(401);
    expect((await w.ask("POST", "/v1/auth/devices:renew", undefined, { renewalToken: phone.renewalToken })).status).toBe(401);
    const again = await w.signIn("ana@example.com");
    expect([again.status, again.body.error.code]).toEqual([403, "account_closed"]);
    expect(w.calls).toEqual([`photos ${alone.pub}:ended`, `gateway ${alone.pub}:ended`, `billing ${alone.pub}:ended`]);
    expect(w.mail.map((m) => m.templateKey)).not.toContain("account.deleted");

    delete w.says.photos;
    // Not before its time, and then to the end.
    expect(await runDeletions(w.env, MIN)).toBe(0);
    pass(11 * MIN);
    expect(await runDeletions(w.env, MIN)).toBe(1);
    expect(w.mail.at(-1)).toMatchObject({ templateKey: "account.deleted", recipient: { address: "ana@example.com" }, templateData: { files: "keep", filesLeft: 0 } });
    expect(w.words("ana@example.com", phone.user.id, phone.user.id.slice(4, 12), alone.id)).toEqual([]);
    expect(w.get("SELECT state FROM identity_deletions")).toEqual([{ state: "done" }]);
    const anew = await w.signIn("ana@example.com");
    expect([anew.status, (anew.body.data.user as { id: string }).id === phone.user.id]).toEqual([200, false]);
  });

  it("cut off at any call, it is taken up again and comes to the same end; the others are as they were", async () => {
    const start = async () => {
      const w = world();
      const [ana, ben] = [await w.person("ana@example.com"), await w.person("ben@example.com")];
      const [one, two, family, bens] = [w.org("a", { [ana.id]: "owner" }), w.org("c", { [ana.id]: "owner" }), w.org("b", { [ben.id]: "owner", [ana.id]: "admin" }), w.org("d", { [ben.id]: "owner" })];
      w.onlyByCron();
      let photos = 0;
      w.says.photos = (p) => (p.includes("members") ? { done: true } : ++photos % 3 ? { done: false, soon: true } : { done: true });
      return { w, ana, ben, orgs: { one, two, family, bens } };
    };
    // Every statement and every call is a place to stop at.
    const cutAt = async (n: number): Promise<{ stopped: boolean; end: string; ben: string }> => {
      const { w, ana, ben, orgs } = await start();
      expect((await w.remove(ana.token, "ana@example.com")).status).toBe(200);
      let left = n;
      let stopped = false;
      const tick = () => { if (left-- === 0) { stopped = true; throw new Error("cut"); } if (left < 0 && stopped) throw new Error("still gone"); };
      const [db, env] = [w.env.PLATFORM_DB as unknown as { prepare: (s: string) => { all: () => Promise<unknown>; bind: (...v: unknown[]) => unknown } ; batch: (l: unknown[]) => Promise<unknown> }, w.env as unknown as Record<string, { fetch: (u: string, i?: RequestInit) => Promise<Response> }>];
      const cut = {
        ...env,
        PLATFORM_DB: { prepare: (s: string) => { const st = db.prepare(s); const real = st.all.bind(st); st.all = async () => (tick(), real()); return st; }, batch: async (l: unknown[]) => (tick(), db.batch(l)) },
        ...Object.fromEntries(["PHOTOS_WORKER", "IMMICH_GATEWAY_WORKER", "BILLING_WORKER", "NOTIFICATIONS_WORKER"].map((k) => [k, { fetch: async (u: string, i?: RequestInit) => (tick(), env[k]!.fetch(u, i)) }])),
      } as unknown as Env;
      quiet();
      await runDeletions(cut, MIN).catch(() => undefined);
      for (let i = 0; i < 4; i++) { pass(DAY); await runDeletions(w.env, MIN); }
      const end = JSON.stringify([w.get("SELECT state, problem FROM identity_deletions"), w.words("ana@example.com", ana.id, orgs.one.id, orgs.two.id), w.get("SELECT name, status FROM membership_organizations ORDER BY name"), w.get("SELECT count(*) AS n FROM identity_deletion_workspaces")]);
      return { stopped, end, ben: JSON.stringify([w.get("SELECT status FROM identity_users WHERE email_lower = 'ben@example.com'"), w.get<{ n: number }>("SELECT count(*) AS n FROM membership_organization_members WHERE subject_id = ? AND status = 'active'", ben.id)]) };
    };
    const whole = await cutAt(1e9);
    expect([whole.stopped, whole.end]).toEqual([false, JSON.stringify([[{ state: "done", problem: null }], [], [{ name: "b", status: "active" }, { name: "d", status: "active" }], [{ n: 0 }]])]);
    let n = 0;
    for (; ; n++) {
      const r = await cutAt(n);
      if (!r.stopped) break;
      expect([n, r.end, r.ben]).toEqual([n, whole.end, whole.ben]);
    }
    expect(n).toBeGreaterThan(60);
  }, 60_000);

  it("a Worker that does not answer keeps only its own part waiting, is seen, and is tried for ever", async () => {
    const w = world();
    const log = quiet();
    const ana = await w.person("ana@example.com");
    const alone = w.org("a", { [ana.id]: "owner" });
    w.says.billing = () => 503;
    await w.remove(ana.token, "ana@example.com", "delete");
    await w.settled();
    expect(w.calls).toContain(`photos ${alone.pub}:ended`);
    // Its rows are not touched while something of it is not done.
    expect(w.get("SELECT status FROM membership_organizations")).toEqual([{ status: "deleted" }]);
    const waits: number[] = [];
    for (let i = 1; i < STUCK_AFTER; i++) {
      const [d] = w.get<{ next_at: string; state: string }>("SELECT next_at, state FROM identity_deletions");
      expect(d!.state).toBe("running");
      waits.push(Math.round((Date.parse(d!.next_at) - Date.now()) / 1000) * 1000);
      pass(waits.at(-1)! + 1000);
      await runDeletions(w.env, MIN);
    }
    expect([...waits].sort((a, b) => a - b)).toEqual(waits);
    expect(Math.max(...waits)).toBeLessThanOrEqual(DAY);
    expect(w.get("SELECT state, problem, attempts FROM identity_deletions")).toEqual([{ state: "stuck", problem: "billing", attempts: STUCK_AFTER }]);
    expect(log.at(-1)).toContain("somebody has to look at it");
    expect((await w.ask("GET", "/health")).body.data.checks).toMatchObject({ deletions: { on: true, stuck: 1 } });
    // The log and the row say which step it was, and not whose account.
    expect(log.join()).not.toMatch(/example\.com|usr_/);
    delete w.says.billing;
    pass(DAY + 1);
    expect(await runDeletions(w.env, MIN)).toBe(1);
    expect((await w.ask("GET", "/health")).body.data.checks).toMatchObject({ deletions: { stuck: 0 } });
  });

  it("somebody who is in the workspace after all keeps it, and the person is not erased", async () => {
    const w = world();
    quiet();
    const [ana, ben] = [await w.person("ana@example.com"), await w.person("ben@example.com")];
    const alone = w.org("a", { [ana.id]: "owner" });
    w.says.photos = () => ({ done: false, soon: false });
    await w.remove(ana.token, "ana@example.com");
    await w.settled();
    w.db.prepare("INSERT INTO membership_organization_members (id, org_id, subject_id, created_at, updated_at) VALUES ('late', ?, ?, 'x', 'x')").run(alone.id, ben.id);
    delete w.says.photos;
    pass(DAY);
    expect(await runDeletions(w.env, MIN)).toBe(0);
    expect(w.get("SELECT count(*) AS n FROM membership_organizations")).toEqual([{ n: 1 }]);
    expect(w.get("SELECT status FROM identity_users ORDER BY email_lower")).toEqual([{ status: "deleted" }, { status: "active" }]);
  });

  it("the last mail is worth some tries, and not the deletion", async () => {
    const w = world();
    quiet();
    const ana = await w.person("ana@example.com");
    const c = (await w.ask("POST", "/v1/auth/account/deletion:code", ana.token)).body.data as { challengeId: string };
    const code = w.code();
    w.mailWorks(false);
    await w.ask("POST", "/v1/auth/account/deletion", ana.token, { confirm: "ana@example.com", challengeId: c.challengeId, code, files: "keep" });
    await w.settled();
    let n = 0;
    while (w.get("SELECT 1 FROM identity_deletions WHERE state <> 'done'").length && ++n < 20) { pass(DAY); await runDeletions(w.env, MIN); }
    expect(n).toBeGreaterThan(2);
    expect(n).toBeLessThan(STUCK_AFTER);
    expect(w.words("ana@example.com", ana.id)).toEqual([]);
  });

  it("with days to think again nothing is touched before they are over", async () => {
    const w = world({ ACCOUNT_DELETION_UNDO_DAYS: "7" });
    const ana = await w.person("ana@example.com");
    w.org("a", { [ana.id]: "owner" });
    await w.remove(ana.token, "ana@example.com");
    await w.settled();
    pass(6 * DAY);
    await runDeletions(w.env, MIN);
    expect(w.calls).toEqual([]);
    pass(DAY + 1);
    expect(await runDeletions(w.env, MIN)).toBe(1);
  });
});

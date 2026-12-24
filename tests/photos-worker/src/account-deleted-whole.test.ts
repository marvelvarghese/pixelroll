import type { DeletionPreview } from "@saas/contracts/deletion";
import { AiRunner } from "@photos-worker/ai/ai-runner";
import { PeopleIndex } from "@photos-worker/ai/people-index";
import { route as gateway } from "@immich-gateway-worker/router";
import { route as photos } from "@photos-worker/router";
import type { Env as IdentityEnv } from "../../../apps/identity-worker/src/env";
import { route as identity } from "../../../apps/identity-worker/src/router";
import { runDeletions } from "../../../apps/identity-worker/src/services/deletion";
import { exifSegment, jpeg, sof } from "../../media/src/build";
import { agentWorld } from "./agent-world";
import { objects, ORG, orgUuid, OTHER_ORG, pass, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

// Deleting an account from the button to the last row, with the real
// identity-worker, photos-worker, storage-hub-worker and Immich gateway.

const RealDate = Date;
afterEach(() => {
  globalThis.Date = RealDate;
  restoreGlobals();
});
let shot = 0;
const photo = () => jpeg(exifSegment({ 0x0131: { ascii: `w${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 10:00:00" }, 0x9011: { ascii: "+00:00" } } } }), sof(4000, 3000));

async function world() {
  const w = await photosWorld();
  // `new Date()` goes with the clock that `pass` moves.
  globalThis.Date = class extends RealDate {
    constructor(...a: unknown[]) {
      super(...((a.length ? a : [globalThis.Date.now()]) as []));
    }
  } as DateConstructor;
  // `pass` sets it on this one.
  globalThis.Date.now = RealDate.now;
  const db = w.env.PLATFORM_DB as D1Database;
  const ended: string[] = [];
  const to = (route: (r: Request, e: never) => Promise<Response>) => ({ fetch: (u: string, i?: RequestInit) => route(new Request(u, i), w.env as never) });
  const env = {
    ENVIRONMENT: "local", DEBUG_DELIVERY: "true", ACCOUNT_DELETION: "on", PLATFORM_DB: db,
    PHOTOS_WORKER: to(photos), IMMICH_GATEWAY_WORKER: to(gateway),
    BILLING_WORKER: { fetch: async (u: string) => (ended.push(new URL(u).pathname), Response.json({ data: { done: true } })) },
  } as unknown as IdentityEnv;
  const ask = async <T>(method: string, path: string, token?: string, body?: unknown) => {
    const r = await identity(new Request(`https://i${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
    return { status: r.status, data: ((await r.json()) as { data: T }).data };
  };
  /** Somebody who signs in, is known to the photos as `as` was, and has a place in these workspaces. */
  const person = async (email: string, as: string, places: Record<string, string>) => {
    const c = (await ask<{ challengeId: string; delivery: { code: string } }>("POST", "/v1/auth/login/start", undefined, { email })).data;
    const s = (await ask<{ token: string; user: { id: string } }>("POST", "/v1/auth/login/complete", undefined, { challengeId: c.challengeId, code: c.delivery.code })).data;
    for (const [org, role] of Object.entries(places)) {
      await db.prepare("INSERT OR IGNORE INTO membership_organizations (id, name, slug, slug_lower, created_at, updated_at) VALUES (?1, ?1, ?1, ?1, 'x', 'x')").bind(orgUuid(org)).run();
      await db.prepare("INSERT INTO membership_organization_members (id, org_id, subject_id, created_at, updated_at) VALUES (?1, ?2, ?3, 'x', 'x')").bind(`m${org}${as}`, orgUuid(org), s.user.id).run();
      await db.prepare("INSERT INTO membership_role_assignments (id, org_id, subject_id, role, created_at) VALUES (?1, ?2, ?3, ?4, 'x')").bind(`r${org}${as}`, orgUuid(org), s.user.id, role).run();
    }
    // The photos were put there under the short ids of the test's world.
    for (const d of dbs) for (const t of await tables(d)) for (const c2 of (await d.prepare(`SELECT name FROM pragma_table_info('${t}')`).all<{ name: string }>()).results) if (/user_id|owner_id|_by$|sharer|shared_with/.test(c2.name) && c2.name !== "by_user") await d.prepare(`UPDATE ${t} SET ${c2.name} = ?1 WHERE ${c2.name} = ?2`).bind(s.user.id, as).run();
    return { token: s.token, id: s.user.id, email };
  };
  const dbs = [w.control, ...[0, 1, 2, 3].map((i) => w.env[`DB_IDX_0${i}`] as D1Database), db];
  const tables = async (d: D1Database) => (await d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'photos_ai_text%'").all<{ name: string }>()).results.map((t) => t.name);
  /** Where any of these words is, in all databases. */
  const find = async (...words: string[]) => {
    const out: string[] = [];
    for (const d of dbs) for (const t of await tables(d)) for (const r of (await d.prepare(`SELECT * FROM ${t}`).all<Record<string, unknown>>()).results) for (const [k, v] of Object.entries(r)) if (typeof v === "string" && words.some((x) => v.includes(x))) out.push(`${t}.${k}`);
    return [...new Set(out)].sort();
  };
  const remove = async (p: { token: string; email: string }, files: "keep" | "delete") => {
    const c = (await ask<{ challengeId: string; code: string }>("POST", "/v1/auth/account/deletion:code", p.token)).data;
    return ask("POST", "/v1/auth/account/deletion", p.token, { confirm: p.email, challengeId: c.challengeId, code: c.code, files });
  };
  const cron = async (times: number) => {
    let done = 0;
    for (let i = 0; i < times; i++) {
      done += await runDeletions(env, 60_000);
      pass(11 * 60_000);
    }
    return done;
  };
  const files = () => [...w.s3.objects.keys()].sort();
  return { ...w, ended, ask, person, find, remove, cron, files };
}

describe("an account, deleted the whole way", () => {
  it.each(["keep", "delete"] as const)("%s: nothing of the person or their workspace is in any database, and another workspace is as it was", async (choice) => {
    const w = await world();
    await w.connect();
    await w.add(photo(), "image/jpeg");
    await w.add(photo(), "image/jpeg");
    await w.run();
    // The other workspace, with a storage of its own.
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const other = (await w.control.prepare("SELECT id FROM photos_tenant WHERE org_id = ?").bind(OTHER_ORG).first<{ id: string }>())!.id;
    await w.connect({ rootPath: "other" }, "usr_owner", OTHER_ORG);
    await w.control.prepare("UPDATE photos_library_member SET user_id = 'usr_ben' WHERE tenant_id = ?").bind(other).run();
    await w.control.prepare("UPDATE storage_connection_health SET created_by = 'usr_ben', alert_email = NULL WHERE tenant_id = ?").bind(other).run();
    const ben = await w.person("ben@example.com", "usr_ben", { [OTHER_ORG]: "owner" });
    const ana = await w.person("ana@example.com", "usr_owner", { [ORG]: "owner" });
    // What was written about the other workspace before says who did it; here that was Ana's short id.
    for (const t of ["events_audit_entries", "events_event_log"]) await (w.env.PLATFORM_DB as D1Database).prepare(`DELETE FROM ${t} WHERE org_id <> ?`).bind(orgUuid(ORG)).run();
    const [bens, others] = [await w.find(ben.id, "ben@example.com"), await w.find(other, OTHER_ORG, orgUuid(OTHER_ORG))];
    const before = w.files();
    expect(before.length).toBeGreaterThan(5);
    const said = (await w.ask<DeletionPreview>("GET", "/v1/auth/account/deletion", ana.token)).data;
    expect(said.storage).toEqual([{ name: "Bucket 1", files: expect.any(Number), bytes: expect.any(Number) }]);
    expect(said.workspaces.map((x) => x.what)).toEqual(["ends"]);

    expect((await w.remove(ana, choice)).status).toBe(200);
    expect(await w.cron(4)).toBe(1);

    expect(await w.find(ana.id, ana.id.slice(4), "ana@example.com", "usr_owner", w.tenantId, ORG, orgUuid(ORG))).toEqual([]);
    expect(await w.find(ben.id, "ben@example.com")).toEqual(bens);
    expect(await w.find(other, OTHER_ORG, orgUuid(OTHER_ORG))).toEqual(others);
    expect(w.ended).toEqual(expect.arrayContaining([`/v1/internal/billing/organizations/${ORG}:ended`]));
    expect(w.ended.join()).not.toContain(OTHER_ORG);
    if (choice === "keep") expect(w.files()).toEqual(before);
    else {
      expect(before.length - w.files().length).toBe(said.storage![0]!.files);
      expect(w.files().filter((f) => f.includes("other"))).toEqual(before.filter((f) => f.includes("other")));
    }
    // Ben goes on as before.
    expect((await w.ask("GET", "/v1/auth/session", ben.token)).status).toBe(200);
  });
});

describe("what Durable Objects keep", () => {
  it.each(["keep", "delete"] as const)("%s: every kind held something of the workspace, and none does afterwards; another workspace's are as they were", async (choice) => {
    const base = await world();
    const runner = objects((s) => new AiRunner({ storage: s } as never, base.env as never) as never);
    const people = objects((s) => new PeopleIndex({ storage: s } as never, base.env as never) as never);
    Object.assign(base.env, { AI_RUNNER: runner.ns, PEOPLE_INDEX: people.ns });
    const w = await agentWorld(base);
    const con = await w.connect();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    await w.connect({ rootPath: "other" }, "usr_owner", OTHER_ORG);
    await w.add(photo(), "image/jpeg");
    await w.run();
    const agent = await w.atHome();
    // An upload that stopped half way: its name, its path, and bytes of the photo.
    const up = "ups_00000000000000000000000001";
    const opened = await w.internal(`/v1/internal/tenants/${w.tenantId}/uploads/${up}`, { method: "POST", body: JSON.stringify({ assetId: "ast_00000000000000000000000001", key: "original/holiday.mov", sizeBytes: 30_000_000, contentType: "video/quicktime" }) });
    expect(opened.status).toBeLessThan(300);
    await w.control.prepare("INSERT INTO photos_upload (id, tenant_id, user_id, library_id, asset_id, connection_id, size_bytes, about, wanted, state, expires_at, created_at, updated_at) VALUES (?, ?, 'usr_owner', ?, 'ast_00000000000000000000000001', ?, 30000000, '{}', 1, 'open', 9e15, 1, 1)").bind(up, w.tenantId, w.libraryId, con.id).run();
    const go = (ns: unknown, name: string, body: unknown) => (ns as DurableObjectNamespace).get(name as never).fetch("https://x/", { method: "POST", body: JSON.stringify(body) });
    await go(runner.ns, w.tenantId, { tenantId: w.tenantId, op: "report", connectionId: "aic_1", outcome: "ok" });
    await go(people.ns, `${w.tenantId}:${w.libraryId}`, { tenantId: w.tenantId, libraryId: w.libraryId });
    await go(w.env.TRANSFER_QUEUE, w.tenantId, { tenantId: w.tenantId });
    await go(w.env.PLACEMENT_KEEPER, w.tenantId, { tenantId: w.tenantId, survey: "test" });
    await go(w.env.FILE_INDEXER, `${w.tenantId}:${con.id}`, { op: "ensure", who: { tenantId: w.tenantId, connectionId: con.id } });
    await go(w.env.POOL_LEDGER, `${w.tenantId}:default`, { op: "set", connectionId: con.id, capBytes: null, usedBytes: 5 });

    const kinds = { runner, people, uploads: w.uploads, queue: w.transfers, keepers: w.keepers, indexers: w.indexers, governors: w.governors, ledgers: w.ledgers, sessions: w.sessions };
    const held = (mine: boolean) => Object.fromEntries(Object.entries(kinds).map(([k, o]) => [k, [...o.all].filter(([name, x]) => (name.startsWith(w.tenantId) || name === agent.agentId) === mine && (x.storage.data.size > 0 || (mine && x.storage.alarmAt !== null))).length]));
    for (const [k, n] of Object.entries(held(true))) expect([k, n > 0]).toEqual([k, true]);
    const others = held(false);
    expect(Object.values(others).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);

    const ana = await w.person("ana@example.com", "usr_owner", { [ORG]: "owner" });
    expect((await w.remove(ana, choice)).status).toBe(200);
    expect(await w.cron(4)).toBe(1);
    expect(held(true)).toEqual(Object.fromEntries(Object.keys(kinds).map((k) => [k, 0])));
    expect(held(false)).toEqual(others);
    // The machine at home is cut off, and its token opens nothing.
    expect((await w.side("GET", "/channel", agent.token, { headers: { upgrade: "websocket" } })).status).toBe(401);
  });

  it("storage-hub-worker forgets nothing without a deleted account", async () => {
    const w = await world();
    await w.connect();
    const before = [...w.governors.all.values()].map((x) => x.storage.data.size);
    expect((await w.internal(`/v1/internal/tenants/${w.tenantId}:ended`, { method: "POST" })).status).toBe(409);
    expect((await w.internal(`/v1/internal/tenants/${w.tenantId}:ended`, { method: "POST", headers: { "x-internal-actor": "someone" } })).status).not.toBe(200);
    expect([...w.governors.all.values()].map((x) => x.storage.data.size)).toEqual(before);
  });
});

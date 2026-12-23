import type { ConnectionProbe } from "@saas/contracts/photos";
import { CHECK_EVERY_MS } from "@storage-hub-worker/connection-governor";
import { healthScore, type HealthInput } from "@storage-hub-worker/health";
import { xmlError } from "../../storage-adapters/src/fakes/s3";
import { data, errorCode, hubWorld, ORG, orgUuid, OTHER_ORG, pass, restoreGlobals } from "./hub-world";

// A failed audit write is only logged, so watch the log.
const warnings: string[] = [];
const realWarn = console.warn;
beforeEach(() => {
  warnings.length = 0;
  console.warn = (m: string) => void warnings.push(m);
});
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const HOUR = 60 * 60 * 1000;

describe("the health score", () => {
  const good: HealthInput = { breaker: "closed", checks: [true, true, true], pace: 1, latencyMs: 200, quotaUsed: 1, quotaTotal: 100 };
  it.each<[string, Partial<HealthInput>, number]>([
    ["is 1 when nothing is wrong", {}, 1],
    ["is 1 for a connection not checked yet", { checks: [], pace: null, latencyMs: null, quotaUsed: null, quotaTotal: null }, 1],
    ["is 0 while the breaker is open", { breaker: "open" }, 0],
    ["is low while a trial is on", { breaker: "half_open" }, 0.3],
    ["drops for a provider that keeps slowing us down", { pace: 0.5 }, 0.85],
    ["does not reward going faster than the hint", { pace: 4 }, 1],
    ["drops for slow answers", { latencyMs: 10_000 }, 0.7],
    ["drops when nearly full", { quotaUsed: 96 }, 0.8],
  ])("%s", (_n, over, want) => expect(healthScore({ ...good, ...over })).toBe(want));

  it("counts a recent failure more than an old one", () => {
    const newest = healthScore({ ...good, checks: [false, true, true, true] });
    const oldest = healthScore({ ...good, checks: [true, true, true, false] });
    expect(newest).toBeLessThan(oldest);
    expect(oldest).toBeLessThan(1);
  });
});

describe("a lost credential", () => {
  it("trips the breaker, asks its owner to reconnect once, and is in the audit trail", async () => {
    const w = await hubWorld();
    const con = await w.connect({ label: "Family Drive" }, "usr_admin");
    const [ref] = (await w.control.prepare("SELECT integration_ref AS r FROM storage_connection").all<{ r: string }>()).results.map((x) => x.r);
    w.refuse.add(ref!);
    const read = () => w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=c1/x`);
    // Several calls notice at once.
    for (const r of await Promise.all([read(), read(), read()])) expect(await errorCode(r)).toEqual([409, "connection_tripped"]);
    expect(await w.connection(con.id)).toMatchObject({ breaker: "open", breakerReason: "auth", healthScore: 0 });
    expect(w.mail).toHaveLength(1);
    expect(w.mail[0]).toMatchObject({ templateKey: "storage.connection.reconnect", recipient: { address: "usr_admin@example.com" }, orgId: orgUuid(ORG), templateData: { label: "Family Drive" } });
    expect((await w.events()).map((e) => [e.type, e.actor_id, e.org_id])).toEqual([
      ["storage.connection.created", "usr_admin", orgUuid(ORG)],
      ["storage.connection.tripped", "storage-hub-worker", orgUuid(ORG)],
    ]);
    expect(warnings).toEqual([]);
    // Hours of failed trials do not write again.
    for (let i = 0; i < 6; i++) {
      pass(HOUR + 1000);
      await w.governors.ring();
    }
    expect(w.mail).toHaveLength(1);
  });

  it("does not write about an outage, which ends by itself", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    globalThis.fetch = (async () => xmlError(500, "InternalError")) as typeof fetch;
    for (let i = 0; i < 5; i++) await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=c1/x`);
    expect(await w.connection(con.id)).toMatchObject({ breaker: "open", breakerReason: "unavailable" });
    expect(w.mail).toEqual([]);
  });
});

describe("checks on schedule", () => {
  it("bring a connection back by themselves once the provider answers again", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    globalThis.fetch = (async () => xmlError(500, "InternalError")) as typeof fetch;
    for (let i = 0; i < 5; i++) await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=c1/x`);
    pass(31_000);
    expect(await w.governors.ring()).toBe(1);
    expect((await w.connection(con.id)).breaker).toBe("open"); // still down: the wait doubles
    globalThis.fetch = w.s3.fetchFn as typeof fetch;
    pass(31_000);
    expect(await w.governors.ring()).toBe(0);
    pass(31_000);
    expect(await w.governors.ring()).toBe(1);
    const back = await w.connection(con.id);
    expect(back).toMatchObject({ breaker: "closed", breakerReason: null });
    expect(back.healthScore).toBeGreaterThan(0);
    expect(back.healthScore).toBeLessThan(1); // it remembers the failed check
    expect((await w.events()).map((e) => e.type)).toEqual(["storage.connection.created", "storage.connection.tripped", "storage.connection.restored"]);
  });

  it("run every six hours on a connection nobody uses, and keep its history", async () => {
    const w = await hubWorld();
    const con = await w.connect({ capBytes: 1000 });
    await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=c1/none`);
    for (let i = 0; i < 3; i++) {
      pass(CHECK_EVERY_MS * 1.1 + 1000);
      expect(await w.governors.ring()).toBe(1);
    }
    const history = await data<ConnectionProbe[]>(await w.call(`/storage/connections/${con.id}/probes`));
    expect(history).toHaveLength(12);
    expect(history.map((p) => p.at)).toEqual([...history.map((p) => p.at)].sort().reverse());
    expect((await w.connection(con.id)).checkedAt).toBe(history[0]!.at);
    pass(91 * 24 * HOUR);
    await w.governors.ring();
    expect(await data<ConnectionProbe[]>(await w.call(`/storage/connections/${con.id}/probes`))).toHaveLength(4);
  });

  it("leave a paused connection alone, and stop for a removed one", async () => {
    const w = await hubWorld();
    const keep = await w.connect();
    const con = await w.connect();
    for (const c of [keep, con]) await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${c.id}/objects?path=${c.rootPath}/none`);
    await w.call(`/storage/connections/${con.id}`, "PATCH", { state: "paused" });
    w.s3.requests.length = 0;
    pass(CHECK_EVERY_MS * 1.1 + 1000);
    await w.governors.ring();
    expect(new Set(w.s3.requests.map((r) => r.url.host))).toEqual(new Set(["s1.test"]));
    await w.call(`/storage/connections/${con.id}`, "DELETE");
    pass(CHECK_EVERY_MS * 1.1 + 1000);
    expect(await w.governors.ring()).toBe(2);
    pass(CHECK_EVERY_MS * 1.1 + 1000);
    expect(await w.governors.ring()).toBe(1);
  });
});

it("shows a connection's history to a member of its workspace only", async () => {
  const w = await hubWorld();
  const con = await w.connect();
  expect((await w.call(`/storage/connections/${con.id}/probes`, "GET", undefined, "usr_viewer")).status).toBe(200);
  expect((await w.call(`/storage/connections/${con.id}/probes`, "GET", undefined, "usr_stranger")).status).toBe(404);
  await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
  expect((await w.call(`/storage/connections/${con.id}/probes`, "GET", undefined, "usr_owner", OTHER_ORG)).status).toBe(404);
});

it("works on when the audit trail and the mail are down", async () => {
  const w = await hubWorld();
  w.env.PLATFORM_DB = { prepare: () => { throw new Error("down"); } };
  w.env.NOTIFICATIONS_WORKER = { fetch: async () => Promise.reject(new Error("down")) };
  const con = await w.connect();
  globalThis.fetch = (async () => xmlError(403, "InvalidAccessKeyId")) as typeof fetch;
  await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=c1/x`);
  expect((await w.connection(con.id)).breaker).toBe("open");
  expect(warnings.filter((m) => m.includes("storage.audit_failed"))).toHaveLength(2);
});

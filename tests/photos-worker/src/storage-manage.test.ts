import type { ConnectionProbe, StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import { fakeAzure } from "../../storage-adapters/src/fakes/azure";
import { fakeDropbox } from "../../storage-adapters/src/fakes/dropbox";
import { fakeS3 } from "../../storage-adapters/src/fakes/s3";
import { data, errorCode, hubWorld, ORG, OTHER_ORG, pass, restoreGlobals } from "./hub-world";

afterEach(restoreGlobals);

type World = Awaited<ReturnType<typeof hubWorld>>;

const refOf = async (w: World, id: string): Promise<string> => (await w.control.prepare("SELECT integration_ref AS r FROM storage_connection WHERE id = ?").bind(id).first<{ r: string }>())!.r;

/** Puts a file on a connection, with the row that says it is a copy of a photo. */
async function hold(w: World, con: StorageConnection, name: string): Promise<string> {
  const stored = await data<{ path: string }>(await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?key=${name}`, { method: "PUT", body: "photo" }));
  const n = String(name.length + stored.path.length).padStart(26, "0");
  const db = w.env.DB_IDX_00 as D1Database;
  await db
    .prepare("INSERT INTO photos_asset (id, tenant_id, library_id, owner_id, checksum_sha1, kind, mime, size_bytes, taken_at, created_at, updated_at) VALUES (?, ?, 'lib_1', 'usr_owner', ?, 'image', 'image/jpeg', 5, 1, 1, 1)")
    .bind(`ast_${n}`, w.tenantId, n.padStart(40, "0"))
    .run();
  await db
    .prepare("INSERT INTO photos_replica (id, tenant_id, asset_id, connection_id, path, checksum_kind, size_bytes, state, created_at) VALUES (?, ?, ?, ?, ?, 'etag', 5, 'ok', 1)")
    .bind(`rep_${n}`, w.tenantId, `ast_${n}`, con.id, stored.path)
    .run();
  return stored.path;
}

const keys = { accessKeyId: "AKIAGOOD", secretAccessKey: "a-new-secret" };

describe("settings", () => {
  it("change what an owner may change, and are audited by name only", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    const patch = { label: " NAS ", tier: "cold", mode: "append", capBytes: 5000, priority: 9, failureDomain: { location: "Home" } };
    const res = await w.call(`/storage/connections/${con.id}`, "PATCH", patch, "usr_admin");
    expect(await data(res)).toMatchObject({ label: "NAS", tier: "cold", mode: "append", capBytes: 5000, priority: 9, failureDomain: { provider: "s3:s1.test", location: "Home" }, account: "s1.test/photos" });
    expect((await data<StorageConnection>(await w.call(`/storage/connections/${con.id}`, "PATCH", { capBytes: null, failureDomain: { location: null } }))).failureDomain.location).toBeNull();
    const last = (await w.events()).at(-1)!;
    expect([last.type, JSON.parse(last.payload)]).toEqual(["storage.connection.updated", { label: "NAS", provider: "s3-compatible", changed: ["cap_bytes", "failure_domain"] }]);
  });

  it("are refused by field, and then none of them is applied", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    const res = await w.call(`/storage/connections/${con.id}`, "PATCH", { label: "New", mode: "x", tier: 1, capBytes: 0, priority: 10, state: "removed", failureDomain: { provider: "" } });
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as { error: { details: { fields: Record<string, unknown> } } };
    expect(Object.keys(error.details.fields).sort()).toEqual(["capBytes", "failureDomain.provider", "mode", "priority", "state", "tier"]);
    expect((await w.connection(con.id)).label).toBe(con.label);
  });

  it("are for owners and admins of that workspace", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const calls: [string, string, unknown][] = [["", "PATCH", { label: "x" }], [":reauth", "POST", { credentials: keys }], ["/drain", "POST", undefined], ["", "DELETE", undefined]];
    for (const [path, method, body] of calls) {
      expect((await w.call(`/storage/connections/${con.id}${path}`, method, body, "usr_viewer")).status).toBe(403);
      expect((await w.call(`/storage/connections/${con.id}${path}`, method, body, "usr_stranger")).status).toBe(404);
      // An owner, but of another workspace.
      expect((await w.call(`/storage/connections/${con.id}${path}`, method, body, "usr_owner", OTHER_ORG)).status).toBe(404);
    }
    expect(await w.connection(con.id)).toMatchObject({ label: con.label, state: "active" });
  });

  it("check a connection when it is resumed, and resume it whatever is found", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    await w.call(`/storage/connections/${con.id}`, "PATCH", { state: "paused" });
    globalThis.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;
    expect(await data(await w.call(`/storage/connections/${con.id}`, "PATCH", { state: "active" }))).toMatchObject({ state: "active" });
    const probes = await data<ConnectionProbe[]>(await w.call(`/storage/connections/${con.id}/probes`));
    expect(probes.map((p) => [p.kind, p.ok])).toEqual([["auth", false]]);
  });
});

describe("reconnecting", () => {
  it("swaps the key, closes the breaker, and needs only what is secret typed again", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    const path = await hold(w, con, "a.jpg");
    const old = await refOf(w, con.id);
    w.refuse.add(old);
    await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=${path}`);
    expect((await w.connection(con.id)).breaker).toBe("open");
    w.refuse.clear(); // stored keys are still readable; it is the provider that refused them

    const res = await w.call(`/storage/connections/${con.id}:reauth`, "POST", { credentials: { ...keys, region: "" } }, "usr_admin");
    expect(res.status).toBe(200);
    expect(await data(res)).toMatchObject({ id: con.id, breaker: "closed", breakerReason: null, healthScore: 1, account: "s1.test/photos" });
    const now = await refOf(w, con.id);
    expect(now).not.toBe(old);
    expect(w.revoked).toEqual([old]);
    expect(w.credentials.get(`${ORG}:${now}`)).toMatchObject({ endpoint: "https://s1.test", bucket: "photos", secretAccessKey: "a-new-secret" });
    expect((await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=${path}`)).status).toBe(200);
    const events = await w.events();
    expect(events.slice(-2).map((e) => [e.type, e.actor_id])).toEqual([["storage.connection.reconnected", "usr_admin"], ["storage.connection.restored", "storage-hub-worker"]]);
    expect(JSON.stringify(events)).not.toContain("a-new-secret");
  });

  it("needs only the new token when an Azure SAS token has ended", async () => {
    const w = await hubWorld();
    const key = Buffer.alloc(64, 7).toString("base64");
    const azure = fakeAzure({ account: "acc", container: "photos", key, sig: "old" });
    const renewed = fakeAzure({ account: "acc", container: "photos", key, sig: "new" });
    globalThis.fetch = azure.fetchFn as typeof fetch;
    const place = { url: "https://acc.blob.core.windows.net", account: "acc", container: "photos" };
    const con = await w.connect({ provider: "azure-blob", label: "Azure", rootPath: "pix", credentials: { ...place, accountKey: "sv=1&sig=old" } });
    expect(con).toMatchObject({ provider: "azure-blob", account: "acc/photos", rootPath: "pix", failureDomain: { provider: "microsoft", location: "acc.blob.core.windows.net" } });
    globalThis.fetch = renewed.fetchFn as typeof fetch;
    await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=pix/x`);
    expect(await w.connection(con.id)).toMatchObject({ breaker: "open", breakerReason: "auth" });
    const res = await w.call(`/storage/connections/${con.id}:reauth`, "POST", { credentials: { accountKey: "sv=1&sig=new" } });
    expect([res.status, await data(res)]).toMatchObject([200, { breaker: "closed", account: "acc/photos" }]);
  });

  it("refuses a key that does not reach the copies it holds, and keeps the old one", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    const path = await hold(w, con, "a.jpg");
    const old = await refOf(w, con.id);
    const elsewhere = fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" });
    globalThis.fetch = ((u: string, i?: RequestInit) => (new URL(u).host === "other.test" ? elsewhere.fetchFn(u, i) : w.s3.fetchFn(u, i))) as typeof fetch;
    const res = await w.call(`/storage/connections/${con.id}:reauth`, "POST", { credentials: { ...keys, endpoint: "https://other.test" } });
    expect(await errorCode(res)).toEqual([409, "different_account"]);
    expect(await refOf(w, con.id)).toBe(old);
    expect(w.revoked).toHaveLength(1);
    expect(w.revoked).not.toContain(old);
    expect((await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?path=${path}`)).status).toBe(200);
  });

  it("goes by the account when it holds nothing", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    expect(await errorCode(await w.call(`/storage/connections/${con.id}:reauth`, "POST", { credentials: { ...keys, endpoint: "https://other.test" } }))).toEqual([409, "different_account"]);
    expect((await w.call(`/storage/connections/${con.id}:reauth`, "POST", { credentials: keys })).status).toBe(200);
  });

  it("refuses a key the provider refuses", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    const old = await refOf(w, con.id);
    expect(await errorCode(await w.call(`/storage/connections/${con.id}:reauth`, "POST", { credentials: { ...keys, accessKeyId: "AKIABAD" } }))).toEqual([422, "connection_check_failed"]);
    expect([await refOf(w, con.id), w.revoked.includes(old)]).toEqual([old, false]);
  });

  it("lets one of two at the same moment through, and leaves the connection working", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    const again = () => w.call(`/storage/connections/${con.id}:reauth`, "POST", { credentials: keys });
    const statuses = (await Promise.all([again(), again()])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(w.revoked).not.toContain(await refOf(w, con.id));
  });

  it("takes a new sign-in for the same account and access only", async () => {
    const w = await hubWorld();
    const dropbox = fakeDropbox({ token: "good" });
    globalThis.fetch = dropbox.fetchFn as typeof fetch;
    const grant = (n: number, facts: Record<string, string>, provider = "dropbox") => {
      const ref = `isc_${String(n).padStart(32, "d")}`;
      w.credentials.set(`${ORG}:${ref}`, { kind: "oauth", provider, accessToken: "good", expiresIn: 3600, facts });
      return ref;
    };
    const first = grant(1, { accountEmail: "Ana@example.com", access: "app" });
    const con = await data<StorageConnection>(await w.call("/storage/connections", "POST", { provider: "dropbox", integrationRef: first }));
    const reauth = (integrationRef?: string) => w.call(`/storage/connections/${con.id}:reauth`, "POST", { integrationRef });
    expect(await errorCode(await reauth())).toEqual([400, "validation_failed"]);
    // The one it already has: refused before anything could revoke it.
    expect(await errorCode(await reauth(first))).toEqual([409, "credential_in_use"]);
    expect(await errorCode(await reauth(grant(2, { accountEmail: "bo@example.com", access: "app" })))).toEqual([409, "different_account"]);
    expect(await errorCode(await reauth(grant(3, { accountEmail: "ana@example.com", access: "full" })))).toEqual([409, "different_access"]);
    expect(await errorCode(await reauth(grant(4, { accountEmail: "ana@example.com" }, "onedrive")))).toEqual([400, "validation_failed"]);
    const good = grant(5, { accountEmail: "ana@example.com", access: "app" });
    expect((await reauth(good)).status).toBe(200);
    expect(await refOf(w, con.id)).toBe(good);
    expect(w.revoked).toContain(first);
  });
});

describe("draining and removing", () => {
  it("stops new copies, refuses removal while it holds some, and allows it after", async () => {
    const w = await hubWorld();
    await w.connect();
    const con = await w.connect({ role: "backup" });
    await hold(w, con, "a.jpg");
    const drained = await w.call(`/storage/connections/${con.id}/drain`, "POST");
    expect([drained.status, await data<StorageConnectionDetail>(drained)]).toMatchObject([202, { state: "draining", copies: 1 }]);
    const id = "ast_00000000000000000000000001";
    const stored = await data<{ wanted: number; copies: { connectionId: string }[] }>(await w.internal(`/v1/internal/tenants/${w.tenantId}/assets/${id}:store?key=b.jpg`, { method: "POST", body: "b" }));
    expect([stored.wanted, stored.copies.map((c) => c.connectionId)]).toEqual([1, [expect.not.stringMatching(con.id)]]);
    expect(await errorCode(await w.call(`/storage/connections/${con.id}`, "PATCH", { state: "paused" }))).toEqual([409, "policy_invalid"]);
    expect(await errorCode(await w.call(`/storage/connections/${con.id}`, "DELETE"))).toEqual([409, "not_drained"]);
    await (w.env.DB_IDX_00 as D1Database).prepare("DELETE FROM photos_replica WHERE connection_id = ?").bind(con.id).run();
    // Something landed on it a moment ago: the row of another such file may not be written yet.
    expect(await errorCode(await w.call(`/storage/connections/${con.id}`, "DELETE"))).toEqual([409, "not_drained"]);
    pass(61_000);
    expect((await w.call(`/storage/connections/${con.id}`, "DELETE")).status).toBe(200);
    expect((await w.call(`/storage/connections/${con.id}`)).status).toBe(404);
  });

  it("can be stopped", async () => {
    const w = await hubWorld();
    await w.connect();
    const con = await w.connect({ role: "backup" });
    await w.call(`/storage/connections/${con.id}/drain`, "POST");
    expect(await data(await w.call(`/storage/connections/${con.id}`, "PATCH", { state: "active" }))).toMatchObject({ state: "active" });
  });

  it("keeps a primary that takes photos", async () => {
    const w = await hubWorld();
    const first = await w.connect();
    const second = await w.connect({ role: "backup" });
    expect(await errorCode(await w.call(`/storage/connections/${first.id}/drain`, "POST"))).toEqual([409, "policy_invalid"]);
    await w.call(`/storage/connections/${second.id}`, "PATCH", { role: "primary" });
    expect((await w.call(`/storage/connections/${first.id}/drain`, "POST")).status).toBe(202);
    // The one being drained no longer counts.
    expect(await errorCode(await w.call(`/storage/connections/${second.id}`, "PATCH", { role: "backup" }))).toEqual([409, "policy_invalid"]);
    expect(await errorCode(await w.call(`/storage/connections/${second.id}`, "DELETE"))).toEqual([409, "policy_invalid"]);
  });
});

describe("limits", () => {
  const org = (n: number) => `org_${String(n).repeat(32)}`;
  const refusal = async (r: Response) => ((await r.json()) as { error: { code: string; details: unknown } }).error;
  const add = { provider: "s3-compatible", credentials: { endpoint: "https://more.test", bucket: "photos", ...keys } };

  it("refuse a 51st connection for one person, counted over their workspaces", async () => {
    const w = await hubWorld();
    for (const [n, count] of [[1, 20], [2, 20], [3, 10]] as const) {
      await w.call("/photos/tenants", "POST", undefined, "usr_owner", org(n));
      for (let i = 0; i < count; i++) await w.connect({}, "usr_owner", org(n));
    }
    const stored = w.credentials.size;
    const res = await w.call("/storage/connections", "POST", add, "usr_owner", org(3));
    expect([res.status, await refusal(res)]).toMatchObject([409, { code: "connection_limit_reached", details: { limit: 50, per: "user" } }]);
    expect(w.credentials.size).toBe(stored); // refused before the key was kept
    expect(await errorCode(await w.call("/storage/connections/dropbox:connect", "POST", {}, "usr_owner", org(3)))).toEqual([409, "connection_limit_reached"]);
    // Removing one makes room; another person is not affected.
    const [one] = await data<StorageConnection[]>(await w.call("/storage/connections", "GET", undefined, "usr_owner", org(3)));
    await w.call(`/storage/connections/${one!.id}`, "PATCH", { role: "primary" }, "usr_owner", org(3));
    const others = (await data<StorageConnection[]>(await w.call("/storage/connections", "GET", undefined, "usr_owner", org(3)))).filter((c) => c.role !== "primary");
    expect((await w.call(`/storage/connections/${others[0]!.id}`, "DELETE", undefined, "usr_owner", org(3))).status).toBe(200);
    expect((await w.call("/storage/connections", "POST", add, "usr_owner", org(3))).status).toBe(201);
    expect((await w.connect({}, "usr_admin")).state).toBe("active");
  });

  it("refuse a 21st in one pool, and follow the configuration", async () => {
    const w = await hubWorld();
    for (let i = 0; i < 20; i++) await w.connect({}, i % 2 ? "usr_admin" : "usr_owner");
    const res = await w.call("/storage/connections", "POST", add);
    expect([res.status, await refusal(res)]).toMatchObject([409, { code: "connection_limit_reached", details: { limit: 20, per: "pool" } }]);
    w.env.MAX_CONNECTIONS_PER_POOL = "21";
    expect((await w.connect()).state).toBe("active");
  });

  it("give back a sign-in that came one too late", async () => {
    const w = await hubWorld();
    w.env.MAX_CONNECTIONS_PER_POOL = "1";
    await w.connect();
    const ref = `isc_${"e".repeat(32)}`;
    w.credentials.set(`${ORG}:${ref}`, { kind: "oauth", provider: "dropbox", accessToken: "good", facts: {} });
    expect(await errorCode(await w.call("/storage/connections", "POST", { provider: "dropbox", integrationRef: ref }))).toEqual([409, "connection_limit_reached"]);
    expect(w.revoked).toEqual([ref]);
  });
});

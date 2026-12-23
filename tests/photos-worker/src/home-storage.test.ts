import type { ConnectionProbeReport, StorageConnection } from "@saas/contracts/photos";
import { agentWorld, HELLO, type AgentWorld } from "./agent-world";
import { data, errorCode, OTHER_ORG, pass, restoreGlobals } from "./hub-world";

// Folders at home as storage connections (PXG-5), through the real routes and
// Durable Objects. The agent and its folder are in memory.

afterEach(() => restoreGlobals());

const objects = (w: AgentWorld, con: string) => `/v1/internal/tenants/${w.tenantId}/connections/${con}/objects`;
const add = (w: AgentWorld, agentId: string, over: Record<string, unknown> = {}, org?: string) => w.call("/storage/connections", "POST", { provider: "home-agent", agentId, folder: "nas", label: "Cellar", ...over }, "usr_owner", org);
const added = async (w: AgentWorld, agentId: string, over = {}) => data<StorageConnection>(await add(w, agentId, over));

describe("a folder at home", () => {
  let w: AgentWorld;
  beforeEach(async () => void (w = await agentWorld()));

  it("becomes a connection, tried with a file first, and read last", async () => {
    const a = await w.atHome();
    const c = await added(w, a.agentId);
    expect(c).toMatchObject({ provider: "home-agent", label: "Cellar", rootPath: "nas/pixelroll", tier: "cold", mode: "rw", account: "nas", failureDomain: { provider: `home:${a.agentId}` } });
    expect([a.home.state.asked, a.home.files.size]).toEqual([["file.put", "file.delete"], 0]);
    const put = await w.internal(`${objects(w, c.id)}?key=2024/x.jpg`, { method: "PUT", body: "photo" });
    expect(put.status).toBe(201);
    expect([...a.home.files.keys()]).toEqual(["pixelroll/2024/x.jpg"]);
    expect(await (await w.internal(`${objects(w, c.id)}?path=pixelroll/2024/x.jpg`)).text()).toBe("photo");
    const probe = await data<ConnectionProbeReport>(await w.call(`/storage/connections/${c.id}:probe`, "POST"));
    expect([probe.ok, probe.quota.source, probe.checksumKind]).toEqual([true, "provider", "sha256"]);
  });

  it("is only read when its user made it read-only", async () => {
    const a = await w.atHome("NAS", { folders: [{ name: "nas", kind: "local", readOnly: true }] });
    const c = await added(w, a.agentId, { rootPath: "" });
    expect([c.mode, c.rootPath, a.home.state.asked]).toEqual(["ro", "nas", ["file.list"]]);
    expect(await errorCode(await w.internal(`${objects(w, c.id)}?key=x.jpg`, { method: "PUT", body: "x" }))).toEqual([409, "connection_read_only"]);
  });

  it("is refused without an agent of this workspace that is there and offers it", async () => {
    const a = await w.atHome();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    expect(await errorCode(await add(w, a.agentId, {}, OTHER_ORG))).toEqual([400, "validation_failed"]);
    for (const over of [{ agentId: "agt_x" }, { folder: "other" }, { folder: "../nas" }]) expect(await errorCode(await add(w, a.agentId, over))).toEqual([400, "validation_failed"]);
    await a.end.leaves();
    expect(await errorCode(await add(w, a.agentId))).toEqual([409, "agent_offline"]);
  });

  it("is one connection for one place", async () => {
    const a = await w.atHome();
    await added(w, a.agentId, { rootPath: "a/b" });
    for (const rootPath of ["a/b", "a", "a/b/c", ""]) expect(await errorCode(await add(w, a.agentId, { rootPath }))).toEqual([409, "conflict"]);
    await added(w, a.agentId, { rootPath: "a/bc" });
  });

  it("does not end the agent when it is removed", async () => {
    const a = await w.atHome();
    const c = await added(w, a.agentId);
    expect((await w.call(`/storage/connections/${c.id}`, "DELETE")).status).toBe(200);
    expect((await w.list())[0]!.online).toBe(true);
    expect(w.revoked).toEqual([]);
  });

  it("is never reached by a row that names another workspace's agent", async () => {
    const a = await w.atHome();
    const c = await added(w, a.agentId);
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const other = (await w.control.prepare("SELECT id FROM photos_tenant WHERE id <> ?").bind(w.tenantId).first<{ id: string }>())!.id;
    await w.control.prepare("UPDATE storage_connection SET tenant_id = ? WHERE id = ?").bind(other, c.id).run();
    a.home.state.asked.length = 0;
    expect((await w.internal(`/v1/internal/tenants/${other}/connections/${c.id}/objects?path=pixelroll/x`)).status).toBe(409);
    expect(a.home.state.asked).toEqual([]);
  });
});

describe("a machine that is away", () => {
  it("loses nothing, and is used at once when it is back", async () => {
    const w = await agentWorld();
    const a = await w.atHome();
    const c = await added(w, a.agentId);
    await w.internal(`${objects(w, c.id)}?key=x.jpg`, { method: "PUT", body: "photo" });
    await a.end.leaves();
    const read = () => w.internal(`${objects(w, c.id)}?path=pixelroll/x.jpg`);
    // Never a 404, which would be a lost copy.
    for (let i = 0; i < 6; i++) expect((await read()).status).not.toBe(404);
    expect((await w.connection(c.id)).breaker).toBe("open");
    expect((await w.connection(c.id)).breakerReason).toBe("unavailable");
    pass(5 * 60 * 60_000);
    await a.comes();
    expect((await w.connection(c.id)).breaker).toBe("closed");
    expect(await (await read()).text()).toBe("photo");
    expect(w.mail).toEqual([]);
  });
});

describe("a revoked agent", () => {
  it("leaves its connection asking for another, which may take over with the same files", async () => {
    const w = await agentWorld();
    const a = await w.atHome();
    const c = await added(w, a.agentId);
    await w.internal(`${objects(w, c.id)}?key=x.jpg`, { method: "PUT", body: "photo" });
    await w.call(`/storage/agents/${a.agentId}`, "DELETE");
    expect(await errorCode(await w.internal(`${objects(w, c.id)}?path=pixelroll/x.jpg`))).toEqual([409, "connection_tripped"]);
    expect(await w.connection(c.id)).toMatchObject({ breaker: "open", breakerReason: "auth" });

    const db = w.env.DB_IDX_00 as D1Database;
    const id = "0".repeat(26);
    await db.prepare("INSERT INTO photos_asset (id, tenant_id, library_id, owner_id, checksum_sha1, kind, mime, size_bytes, taken_at, created_at, updated_at) VALUES (?, ?, 'lib_1', 'usr_owner', ?, 'image', 'image/jpeg', 5, 1, 1, 1)").bind(`ast_${id}`, w.tenantId, "0".repeat(40)).run();
    await db.prepare("INSERT INTO photos_replica (id, tenant_id, asset_id, connection_id, path, checksum_kind, size_bytes, state, created_at) VALUES (?, ?, ?, ?, 'pixelroll/x.jpg', 'sha256', 5, 'ok', 1)").bind(`rep_${id}`, w.tenantId, `ast_${id}`, c.id).run();
    const b = await w.atHome("New NAS");
    const take = () => w.call(`/storage/connections/${c.id}:reauth`, "POST", { agentId: b.agentId, folder: "nas" });
    // Its folder is empty: the copies are not there.
    expect(await errorCode(await take())).toEqual([409, "different_account"]);
    for (const [k, v] of a.home.files) b.home.files.set(k, v);
    const now = await data<StorageConnection>(await take());
    expect([now.breaker, now.failureDomain.provider]).toEqual(["closed", `home:${b.agentId}`]);
    expect(await (await w.internal(`${objects(w, c.id)}?path=pixelroll/x.jpg`)).text()).toBe("photo");
    expect(w.revoked).toEqual([]);
  });

  it("is not asked for by its hello either", async () => {
    const w = await agentWorld();
    const a = await w.atHome();
    await w.call(`/storage/agents/${a.agentId}`, "DELETE");
    await a.end.says(HELLO);
    expect(await w.list()).toEqual([]);
  });
});

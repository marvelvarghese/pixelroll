import type { ConnectionProbeReport, StorageConnection } from "@saas/contracts/photos";
import { agentWorld, HELLO, type AgentWorld } from "./agent-world";
import { placementWorld } from "./placement-world";
import { data, errorCode, OTHER_ORG, pass, restoreGlobals } from "./hub-world";

// Folders at home as storage connections (PXG-5), through the real routes and
// Durable Objects. The agent and its folder are in memory.

afterEach(() => restoreGlobals());

const objects = (w: AgentWorld, con: string) => `/v1/internal/tenants/${w.tenantId}/connections/${con}/objects`;
const add = (w: Pick<AgentWorld, "call">, agentId: string, over: Record<string, unknown> = {}, org?: string) => w.call("/storage/connections", "POST", { provider: "home-agent", agentId, folder: "nas", label: "Cellar", ...over }, "usr_owner", org);
const added = async (w: Pick<AgentWorld, "call">, agentId: string, over = {}) => data<StorageConnection>(await add(w, agentId, over));

describe("a folder at home", () => {
  let w: AgentWorld;
  beforeEach(async () => void (w = await agentWorld()));

  it("becomes a connection, tried with a file first, and read last", async () => {
    const a = await w.atHome();
    const c = await added(w, a.agentId);
    expect(c).toMatchObject({ provider: "home-agent", label: "Cellar", rootPath: "nas/pixelroll", tier: "cold", mode: "rw", account: "nas", failureDomain: { provider: `home:${a.agentId}` } });
    expect([a.home.state.asked, a.home.files.size]).toEqual([["folder.quota", "file.put", "file.delete"], 0]);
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
    expect([c.mode, c.rootPath, a.home.state.asked]).toEqual(["ro", "nas", ["folder.quota", "file.list"]]);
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
    for (const rootPath of ["a/b", "a", "a/b/c", ""]) expect(await errorCode(await add(w, a.agentId, { rootPath }))).toEqual([409, "same_place"]);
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

describe("one folder by two ways", () => {
  const [disk, share] = ["d".repeat(32), "e".repeat(32)];
  it("is one place, through another computer, by another protocol, or from inside it", async () => {
    const w = await agentWorld();
    const a = await w.atHome("PC");
    a.home.state.ids = [disk];
    await added(w, a.agentId, { rootPath: "one" });
    const b = await w.atHome("Laptop");
    // Its own folder in the first one's.
    for (const ids of [[disk], [share, disk]]) {
      b.home.state.ids = ids;
      expect(await errorCode(await add(w, b.agentId, { rootPath: "two" }))).toEqual([409, "same_place"]);
    }
    // Known also while the first computer is off.
    await a.end.leaves();
    expect(await errorCode(await add(w, b.agentId, { rootPath: "two" }))).toEqual([409, "same_place"]);
    b.home.state.ids = [share, "../x"];
    expect((await add(w, b.agentId, { rootPath: "two", separate: true })).status).toBe(201);
  });

  it("is refused when a connection moves there, too: one file would be two copies", async () => {
    const w = await agentWorld();
    const [a, b, c] = [await w.atHome("PC"), await w.atHome("Laptop"), await w.atHome("Other PC")];
    a.home.state.ids = [disk];
    b.home.state.ids = [share];
    await added(w, a.agentId, { rootPath: "pixelroll" });
    const two = await added(w, b.agentId, { rootPath: "pixelroll" });
    const move = (more: object) => w.call(`/storage/connections/${two.id}:reauth`, "POST", { agentId: c.agentId, folder: "nas", ...more });
    // The third computer offers the first one's folder: whole, a part of the same place, and from further in.
    c.home.state.ids = [disk];
    for (const rootPath of [undefined, "", "pixelroll/more", "PixelRoll", "PIXELROLL/more"]) expect(await errorCode(await move(rootPath === undefined ? {} : { rootPath }))).toEqual([409, "same_place"]);
    c.home.state.ids = ["f".repeat(32), disk];
    expect(await errorCode(await move({ rootPath: "elsewhere" }))).toEqual([409, "same_place"]);
    expect((await w.connection(two.id)).failureDomain.provider).toBe(`home:${b.agentId}`);
    // Another place in that folder has files of its own, and is one provider with it.
    c.home.state.ids = [disk];
    const moved = await data<StorageConnection>(await move({ rootPath: "elsewhere" }));
    expect((await data<StorageConnection[]>(await w.call("/storage/connections"))).map((x) => x.failureDomain.provider)).toEqual([moved.failureDomain.provider, moved.failureDomain.provider]);
  });

  it.each([true, false])("is found out by asking when the folders have no ids, and by a person when it cannot be asked; with photos: %s", async (photos) => {
    const w = await agentWorld(await placementWorld());
    const a = await w.atHome("PC");
    const b = await w.atHome("Laptop");
    const one = await added(w, a.agentId, { rootPath: "pixelroll", role: "primary" });
    const two = await added(w, b.agentId, { rootPath: "pixelroll", role: "backup" });
    if (photos) {
      // Each has it by the same name, so the moved one's would seem to be there.
      const id = await w.photo();
      await w.run();
      await w.settle();
      const paths = (await w.copies(id)).map((c) => [c.connection_id, c.path]);
      expect(paths).toHaveLength(2);
      expect(paths[0]![1]).toBe(paths[1]![1]);
      expect(paths.map((p) => p[0]).sort()).toEqual([one.id, two.id].sort());
    }
    const before = [...a.home.files.keys()];
    const c = await w.atHome("Other PC", {}, a.home.files);
    const move = (more: object = {}) => w.call(`/storage/connections/${two.id}:reauth`, "POST", { agentId: c.agentId, folder: "nas", ...more });
    for (const more of [{}, { separate: true }]) expect(await errorCode(await move(more))).toEqual([409, "same_place"]);
    await a.end.leaves();
    expect(await errorCode(await move())).toEqual([409, "place_unknown"]);
    expect((await w.connection(two.id)).failureDomain.provider).toBe(`home:${b.agentId}`);
    expect([...a.home.files.keys()]).toEqual(before);
    expect((await move({ separate: true })).status).toBe(200);
    expect((await w.connection(two.id)).failureDomain.provider).toBe(`home:${c.agentId}`);
  });

  it("two places in one folder can move to another agent one after the other, and are one provider meanwhile", async () => {
    const w = await agentWorld();
    const a = await w.atHome("PC");
    a.home.state.ids = [disk];
    const one = await added(w, a.agentId, { rootPath: "one" });
    const two = await added(w, a.agentId, { rootPath: "two" });
    // A share takes these for one folder.
    for (const rootPath of ["One", "TWO/more"]) expect(await errorCode(await add(w, a.agentId, { rootPath }))).toEqual([409, "same_place"]);
    const b = await w.atHome("New PC");
    b.home.state.ids = [disk];
    await w.call(`/storage/agents/${a.agentId}`, "DELETE");
    const move = async (id: string) => data<StorageConnection>(await w.call(`/storage/connections/${id}:reauth`, "POST", { agentId: b.agentId, folder: "nas" }));
    const providers = async () => [(await w.connection(one.id)).failureDomain.provider, (await w.connection(two.id)).failureDomain.provider];
    await move(one.id);
    expect(await providers()).toEqual([`home:${b.agentId}`, `home:${b.agentId}`]);
    await move(two.id);
    expect(await providers()).toEqual([`home:${b.agentId}`, `home:${b.agentId}`]);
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

describe("a machine that is on, whose disk is not there", () => {
  it("stays away, and does not begin its week anew each time it connects", async () => {
    const w = await agentWorld();
    const a = await w.atHome();
    const c = await added(w, a.agentId);
    a.home.state.away = true;
    for (let i = 0; i < 6; i++) expect((await w.internal(`${objects(w, c.id)}?path=pixelroll/x.jpg`)).status).not.toBe(404);
    const since = async () => (await w.control.prepare("SELECT tripped_at FROM storage_connection_health WHERE connection_id = ?").bind(c.id).first<{ tripped_at: number }>())!.tripped_at;
    const was = await since();
    expect(was).toBeGreaterThan(0);
    pass(60 * 60_000);
    await a.comes();
    expect([(await w.connection(c.id)).breaker === "closed", await since()]).toEqual([false, was]);
    a.home.state.away = false;
    await a.comes();
    expect((await w.connection(c.id)).breaker).toBe("closed");
  });
});

describe("a machine that is away for days", () => {
  const DAY = 24 * 60 * 60_000;
  const HOUR = 60 * 60_000;
  const realWarn = console.warn;
  beforeEach(() => void (console.warn = () => undefined));
  afterEach(() => void (console.warn = realWarn));

  it("is waited for a week, then a photo gets another copy, and nothing is ever called lost", async () => {
    const w = await agentWorld(await placementWorld());
    const r2 = await w.bucket("r2", "primary");
    const a = await w.atHome();
    const home = await added(w, a.agentId, { role: "backup" });
    const b2 = await w.bucket("b2", "spare");
    const id = await w.photo();
    await w.run();
    await w.settle();
    const at = async () => (await w.copies(id)).filter((c) => c.state === "ok").map((c) => c.connection_id).sort();
    expect([await at(), await w.state(id)]).toEqual([[r2.id, home.id].sort(), "ok"]);

    await a.end.leaves();
    /** Days go by, with the checks and the keeper that belong to them. */
    const days = async (n: number, until = () => true) => {
      for (let h = 0; h < n * 24; h += 6) {
        pass(6 * HOUR);
        await w.governors.ring();
        await w.settle();
        if (!until()) return;
      }
    };
    await days(5);
    expect((await w.connection(home.id)).breaker).toBe("open");
    expect([await at(), await w.state(id)]).toEqual([[r2.id, home.id].sort(), "ok"]);
    // The week begins when the checks have given up on it, which takes them up to two days.
    await days(5);
    expect([await at(), await w.state(id)]).toEqual([[r2.id, home.id, b2.id].sort(), "ok"]);

    // Back: its copy counts again, and the spare's is not needed.
    await a.comes();
    await w.settle();
    await days(1);
    expect([await at(), await w.state(id)]).toEqual([[r2.id, home.id].sort(), "ok"]);
    expect(a.home.files.size).toBeGreaterThan(0);
    expect((await w.events()).map((e) => e.type)).not.toContain("photos.replica.lost");
  });

  it("can be emptied and removed when it will never be back", async () => {
    const w = await agentWorld(await placementWorld());
    await w.bucket("r2", "primary");
    const a = await w.atHome();
    const home = await added(w, a.agentId, { role: "backup" });
    await w.bucket("b2", "backup");
    await w.photo();
    await w.run();
    await w.settle();
    await a.end.leaves();
    for (let h = 0; h < 10 * 24; h += 6) {
      pass(6 * HOUR);
      await w.governors.ring();
      await w.settle();
    }
    expect((await w.call(`/storage/connections/${home.id}/drain`, "POST")).status).toBeLessThan(300);
    for (let h = 0; h < 48; h += 6) {
      pass(6 * HOUR);
      await w.governors.ring();
      await w.settle();
    }
    expect((await w.call(`/storage/connections/${home.id}`, "DELETE")).status).toBeLessThan(300);
  });

  it("puts a photo that is only there at risk, and does not give it up", async () => {
    const w = await agentWorld(await placementWorld());
    const a = await w.atHome();
    await added(w, a.agentId, { role: "primary" });
    const id = await w.photo();
    await w.run();
    await a.end.leaves();
    for (let i = 0; i < 40; i++) {
      pass(DAY / 2);
      await w.governors.ring();
      await w.settle();
    }
    expect(await w.state(id)).toBe("last_copy");
    await a.comes();
    await w.settle();
    expect(await w.state(id)).toBe("ok");
    expect(await (await w.photos(`/assets/${id}/original`)).text()).toMatch(/^photo number/);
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

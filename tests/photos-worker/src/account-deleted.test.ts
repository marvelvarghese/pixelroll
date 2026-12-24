import type { ErasureStep } from "@saas/contracts/deletion";
import type { PhotoAlbum, SharedLink } from "@saas/contracts/photos";
import { createSqlExecutor } from "@saas/db/d1";
import { closeAccount, workspacesOfDeletion } from "@saas/db/erasure";
import { route } from "@photos-worker/router";
import { GIVE_UP_MS, SETTLE_MS } from "@photos-worker/account-deleted";
import { exifSegment, jpeg, sof } from "../../media/src/build";
import { errorCode, ORG, OTHER_ORG, pass, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

// What becomes of the photos and their files when an account is deleted.

afterEach(restoreGlobals);

const uuid = (org: string) => org.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
let shot = 0;
const photo = () => jpeg(exifSegment({ 0x0131: { ascii: `d${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 10:00:00" }, 0x9011: { ascii: "+00:00" } } } }), sof(4000, 3000));

/** Ana's workspace with two photos in it, and another one that has a photo on a bucket of its own. */
async function world() {
  const w = await photosWorld();
  await w.connect();
  const ids = [await w.add(photo(), "image/jpeg"), await w.add(photo(), "image/jpeg")];
  await w.run();
  const platform = w.env.PLATFORM_DB as D1Database;
  const x = createSqlExecutor(platform as never);
  const run = (sql: string, ...v: unknown[]) => platform.prepare(sql).bind(...v).run();
  for (const u of ["owner", "admin", "viewer"]) await run("INSERT INTO identity_users (id, email, email_lower, created_at, updated_at) VALUES (?1, ?1 || '@example.com', ?1 || '@example.com', 'x', 'x')", u);
  for (const o of [ORG, OTHER_ORG]) await run("INSERT INTO membership_organizations (id, name, slug, slug_lower, created_at, updated_at) VALUES (?1, 'W', ?1, ?1, 'x', 'x')", uuid(o));
  const join = async (org: string, u: string, role: string) => {
    await run("INSERT INTO membership_organization_members (id, org_id, subject_id, created_at, updated_at) VALUES (?1, ?2, ?3, 'x', 'x')", `m${org}${u}`, uuid(org), `usr_${u}`);
    await run("INSERT INTO membership_role_assignments (id, org_id, subject_id, role, created_at) VALUES (?1, ?2, ?3, ?4, 'x')", `r${org}${u}`, uuid(org), `usr_${u}`, role);
  };
  const close = (u: string, files: "keep" | "delete") => closeAccount(x, { id: `del-${u}`, userId: u, files, now: new Date(Date.now()), undoDays: 0 });
  const ask = (path: string, headers: Record<string, string> = { "x-internal-actor": "identity-worker" }, method = "POST") => route(new Request(`https://p/v1/internal/organizations/${path}`, { method, headers }), w.env as never);
  /** One call, as identity-worker makes it. */
  const step = async (path: string): Promise<ErasureStep> => {
    const res = await ask(path);
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    return ((await res.json()) as { data: ErasureStep }).data;
  };
  /** As often as it says so; answers how often that was. */
  const through = async (path: string, most = 30): Promise<number> => {
    for (let n = 1; n <= most; n++) {
      const s = await step(path);
      if (s.done) return n;
      if (!s.soon) return -n;
    }
    throw new Error("does not end");
  };
  const files = () => [...w.s3.objects.keys()].sort();
  const dbs = [w.control, ...[0, 1, 2, 3].map((i) => w.env[`DB_IDX_0${i}`] as D1Database)];
  /** Rows of a tenant, in all tables. */
  const rows = async (tenant = w.tenantId): Promise<number> => {
    let n = 0;
    for (const db of dbs) for (const t of (await db.prepare("SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name = 'tenant_id')").all<{ name: string }>()).results) n += (await db.prepare(`SELECT count(*) AS n FROM ${t.name} WHERE tenant_id = ?`).bind(tenant).first<{ n: number }>())!.n;
    return n + (await w.control.prepare("SELECT count(*) AS n FROM photos_tenant WHERE id = ?").bind(tenant).first<{ n: number }>())!.n;
  };
  return { ...w, ids, x, join, close, ask, step, through, files, rows };
}

describe("a workspace that ends with its account", () => {
  it("is not touched without a deleted account, whoever asks", async () => {
    const w = await world();
    await w.join(ORG, "owner", "owner");
    const before = await w.rows();
    expect(await errorCode(await w.ask(`${ORG}:ended`))).toEqual([409, "precondition_failed"]);
    for (const h of [{}, { "x-internal-actor": "membership-worker" }, { "x-internal-actor": "identity-worker", "x-actor-subject-id": "usr_owner" }] as Record<string, string>[]) expect((await w.ask(`${ORG}:ended`, h)).status).toBe(404);
    expect(await errorCode(await w.ask(`${ORG}/members/usr_owner:deleted`))).toEqual([409, "precondition_failed"]);
    // Deleted, but it is another workspace that ends.
    await w.close("owner", "delete");
    expect(await errorCode(await w.ask(`${OTHER_ORG}:ended`))).toEqual([409, "precondition_failed"]);
    // Somebody is in it after all.
    await w.join(ORG, "viewer", "viewer");
    expect(await errorCode(await w.ask(`${ORG}:ended`))).toEqual([409, "precondition_failed"]);
    expect(await w.rows()).toBe(before);
  });

  it("the files stay where they are, every one, and nothing else does", async () => {
    const w = await world();
    await w.join(ORG, "owner", "owner");
    const link = await w.json<SharedLink>("/shared-links", { method: "POST", body: JSON.stringify({ assetIds: [w.ids[0]] }) });
    // One in the trash of the storage, and one file on its way out: they stay too, once nobody is there to see to them.
    await w.post("/assets:trash", { assetIds: [w.ids[1]] });
    await w.post("/assets:delete", { assetIds: [w.ids[1]] });
    await w.settled();
    const before = w.files();
    expect(before.length).toBeGreaterThan(2);
    await w.close("owner", "keep");
    expect(await w.through(`${ORG}:ended`)).toBeLessThan(0);
    expect((await route(new Request(`https://p/v1/public/photos/shares/${link.key}`), w.env as never)).status).toBe(404);
    expect(await w.rows()).toBe(1);
    // Work from before writes something late; it is found when it is looked at again.
    await (w.env.DB_IDX_00 as D1Database).prepare("INSERT INTO photos_change (id, tenant_id, entity, entity_id, op, at) VALUES ('chg_late', ?, 'asset', 'x', 'upsert', 1)").bind(w.tenantId).run();
    pass(SETTLE_MS + 1);
    expect(await w.through(`${ORG}:ended`)).toBeLessThan(0);
    expect(await w.through(`${ORG}:ended`)).toBeGreaterThan(0);
    expect(await w.rows()).toBe(0);
    expect(w.files()).toEqual(before);
  });

  it("the files go when that was asked for, but none that PixelRoll did not write", async () => {
    const w = await world();
    await w.join(ORG, "owner", "owner");
    const db = w.env.DB_IDX_00 as D1Database;
    const own = (await db.prepare("SELECT connection_id, path FROM photos_replica WHERE asset_id = ?").bind(w.ids[0]).first<{ connection_id: string; path: string }>())!;
    // One that was there before it was a photo, and one PixelRoll never heard of.
    await db.prepare("INSERT INTO photos_adopted_file (tenant_id, connection_id, path, asset_id, import_id, adopted_at) VALUES (?, ?, ?, ?, 'imp_1', 1)").bind(w.tenantId, own.connection_id, own.path, w.ids[0]).run();
    const [prefix] = w.files()[0]!.split("/");
    w.s3.objects.set(`${prefix}/holiday.txt`, { body: new TextEncoder().encode("mine"), etag: "e", meta: {}, at: 0 } as never);
    expect(w.files().length).toBeGreaterThan(4);
    const said = await (await w.ask(`${ORG}:files`, undefined, "GET")).json() as { data: { storage: { name: string; files: number }[] } };
    const written = (await db.prepare("SELECT count(*) AS n FROM photos_replica WHERE tenant_id = ?").bind(w.tenantId).first<{ n: number }>())!.n;
    expect(said.data).toEqual({ storage: [{ name: "Bucket 1", files: written - 1, bytes: expect.any(Number) }], encryptedLibraries: 0 });
    expect((await w.ask(`${ORG}:files`, {}, "GET")).status).toBe(404);
    await w.close("owner", "delete");
    expect(await w.through(`${ORG}:ended`)).toBeLessThan(0);
    const left = w.files();
    expect(left.filter((f) => !f.endsWith("holiday.txt") && !f.endsWith(own.path) && !/\.pixelroll|check/i.test(f))).toEqual([]);
    expect(left.some((f) => f.endsWith("holiday.txt")) && left.some((f) => f.endsWith(own.path))).toBe(true);
    expect((await workspacesOfDeletion(w.x, "del-owner"))[0]).toMatchObject({ filesLeft: 0 });
  });

  it("a storage that does not answer is waited for a week; then what is left is counted, and the rest goes on", async () => {
    const w = await world();
    await w.join(ORG, "owner", "owner");
    const real = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async (u: RequestInfo | URL, i?: RequestInit) => (/\.test/.test(String(u instanceof Request ? u.url : u)) ? (asked++, new Response("no", { status: 403 })) : real(u, i))) as typeof fetch;
    const before = w.files().length;
    await w.close("owner", "delete");
    expect(await w.through(`${ORG}:ended`)).toBeLessThan(0);
    expect(asked).toBeGreaterThan(0);
    // The photos' rows are still there: they say where the files are.
    expect(await w.rows()).toBeGreaterThan(10);
    pass(GIVE_UP_MS + 1);
    expect(await w.through(`${ORG}:ended`)).toBeLessThan(0);
    pass(SETTLE_MS + 1);
    await w.through(`${ORG}:ended`);
    expect(await w.rows()).toBe(0);
    expect(w.files().length).toBe(before);
    expect((await workspacesOfDeletion(w.x, "del-owner"))[0]!.filesLeft).toBeGreaterThanOrEqual(2);
  });

  it("the week begins with the first try, and again with each file that went", async () => {
    const w = await world();
    await w.join(ORG, "owner", "owner");
    await w.close("owner", "delete");
    // Nobody got to it for a month.
    pass(30 * 86_400_000);
    const real = globalThis.fetch;
    let deletes = 0;
    globalThis.fetch = (async (u: RequestInfo | URL, i?: RequestInit) => ((i?.method ?? (u instanceof Request ? u.method : "GET")) === "DELETE" && deletes++ > 0 ? new Response("no", { status: 403 }) : real(u, i))) as typeof fetch;
    expect(await w.through(`${ORG}:ended`)).toBeLessThan(0);
    expect(await w.rows()).toBeGreaterThan(10);
    pass(6 * 86_400_000);
    await w.through(`${ORG}:ended`);
    expect(await w.rows()).toBeGreaterThan(10);
    pass(2 * 86_400_000);
    await w.through(`${ORG}:ended`);
    expect(await w.rows()).toBe(1);
  });

  it("another workspace keeps its photos, files and links", async () => {
    const w = await world();
    await w.join(ORG, "owner", "owner");
    await w.join(OTHER_ORG, "viewer", "owner");
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const other = (await w.control.prepare("SELECT id FROM photos_tenant WHERE org_id = ?").bind(OTHER_ORG).first<{ id: string }>())!.id;
    // Both on one shard, so that only the tenant tells them apart.
    await w.control.prepare("UPDATE photos_tenant SET shard_id = 0 WHERE id = ?").bind(other).run();
    const db = w.env.DB_IDX_00 as D1Database;
    for (const t of ["photos_asset", "photos_derivative", "photos_replica"]) {
      const cols = (await db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all<{ name: string }>()).results.map((c) => c.name);
      const theirs = (c: string) => (c === "tenant_id" ? "?1" : /^(id|asset_id|derivative_id|library_id)$/.test(c) ? `substr(${c}, 1, 4) || 'Z' || substr(${c}, 6)` : c === "path" ? "'theirs/' || path" : c);
      await db.prepare(`INSERT INTO ${t} (${cols.join(", ")}) SELECT ${cols.map(theirs).join(", ")} FROM ${t} WHERE tenant_id = ?2`).bind(other, w.tenantId).run();
    }
    const had = await w.rows(other);
    expect(had).toBeGreaterThan(5);
    await w.close("owner", "delete");
    await w.through(`${ORG}:ended`);
    pass(SETTLE_MS + 1);
    await w.through(`${ORG}:ended`);
    expect([await w.rows(), await w.rows(other)]).toEqual([0, had]);
  });
});

describe("what a person had in a workspace that goes on", () => {
  it("only they saw it: it goes. Others saw it: it stays with them. The rest of the workspace is as it was", async () => {
    const w = await world();
    await w.join(ORG, "owner", "owner");
    await w.join(ORG, "admin", "admin");
    const on = async <T>(actor: string, method: string, path: string, body?: unknown) => w.json<T>(path, { method, actor, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const [bens] = (await on<{ libraries: { id: string }[] }>("usr_admin", "GET", "/tenants/current")).libraries;
    const put = async (lib: string) => ((await (await w.photos(`/libraries/${lib}/assets`, { method: "POST", body: photo() as never, headers: { "content-type": "image/jpeg" }, actor: "usr_admin" })).json()) as { data: { asset: { id: string } } }).data.asset.id;
    await w.share("usr_admin");
    const [alone, among] = [await put(bens!.id), await put(w.libraryId)];
    await w.run();
    const album = await on<PhotoAlbum>("usr_admin", "POST", "/albums", { name: "Ben's", assetIds: [alone, among] });
    const original = (await (w.env.DB_IDX_00 as D1Database).prepare("SELECT path FROM photos_replica WHERE asset_id = ?").bind(alone).first<{ path: string }>())!.path;
    const files = w.files().length;
    await w.close("admin", "keep");
    // Not the other way round: Ana has not deleted anything.
    expect(await errorCode(await w.ask(`${ORG}/members/usr_owner:deleted`))).toEqual([409, "precondition_failed"]);
    expect(await errorCode(await w.ask(`${ORG}:ended`))).toEqual([409, "precondition_failed"]);
    expect(await w.through(`${ORG}/members/usr_admin:deleted`)).toBeGreaterThan(0);
    expect((await w.photos(`/assets/${among}`)).status).toBe(200);
    for (const id of w.ids) expect((await w.photos(`/assets/${id}`)).status).toBe(200);
    const db = w.env.DB_IDX_00 as D1Database;
    expect((await db.prepare("SELECT id, owner_id FROM photos_asset ORDER BY owner_id, id").all<{ id: string; owner_id: string }>()).results.map((r) => [r.id, r.owner_id])).toEqual([...w.ids, among].sort().map((id) => [id, "usr_owner"]));
    expect((await db.prepare("SELECT count(*) AS n FROM photos_album WHERE id = ?").bind(album.id).first<{ n: number }>())!.n).toBe(0);
    // His own photo's file is still on the workspace's storage; only what was made from it went.
    expect(w.files().length).toBeLessThan(files);
    expect(w.files().some((f) => f.endsWith(original))).toBe(true);
    expect(await w.through(`${ORG}/members/usr_admin:deleted`)).toBeGreaterThan(0);
  });
});

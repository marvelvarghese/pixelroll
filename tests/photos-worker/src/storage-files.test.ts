import type { ConnectionFiles, StorageConnection } from "@saas/contracts/photos";
import { photosIndexManifest } from "@saas/db/photos-manifest";
import { contextForTenant, FileIndex, type IndexedFile, type TenantContext } from "@saas/photos-db";
import { FileIndexer, LOOK_EVERY_MS, SLICE_PAGES } from "@storage-hub-worker/file-indexer";
import { driveError, fakeDrive } from "../../storage-adapters/src/fakes/drive";
import { d1 } from "./d1-sqlite";
import { data, errorCode, hubWorld, ORG, OTHER_ORG, pass, restoreGlobals } from "./hub-world";

afterEach(restoreGlobals);

type World = Awaited<ReturnType<typeof hubWorld>>;
const LOOK = LOOK_EVERY_MS * 1.1 + 1000;
const DAY = 24 * 60 * 60 * 1000;

/** A world with a Google Drive that PixelRoll may read whole, holding `count` files. */
async function driveWorld(count: number) {
  const w = await hubWorld();
  const drive = fakeDrive({ token: "good", scope: "full" });
  const calls: string[] = [];
  /** Runs before the provider answers a call. */
  const hook: { before?: ((url: URL) => Response | void) | undefined } = {};
  globalThis.fetch = (async (u: string, i?: RequestInit) => {
    const url = new URL(u);
    calls.push(isListing(url) ? "list files" : url.pathname);
    return hook.before?.(url) ?? drive.fetchFn(u, i);
  }) as typeof fetch;
  const folder = drive.add({ name: "Holidays", mimeType: "application/vnd.google-apps.folder" });
  for (let i = 0; i < count; i++) drive.add({ name: `IMG_${String(i).padStart(5, "0")}.jpg`, parents: [folder.id] });
  const ref = `isc_${"d".repeat(32)}`;
  w.credentials.set(`${ORG}:${ref}`, { kind: "oauth", provider: "google-drive", accessToken: "good", facts: { accountEmail: "ana@example.com", access: "full" } });
  const res = await w.call("/storage/connections", "POST", { provider: "google-drive", integrationRef: ref });
  const con = await data<StorageConnection>(res);
  const files = async (q = ""): Promise<ConnectionFiles> => data(await w.call(`/storage/connections/${con.id}/files${q}`));
  return { ...w, drive, con, files, folder, calls, hook };
}

/** Listing files, and not the folders whose names the adapter needs. */
const isListing = (url: URL) => url.pathname === "/drive/v3/files" && (url.searchParams.get("q") ?? "").includes("mimeType != ");
const names = (f: ConnectionFiles) => f.entries.map((e) => e.name);
/** Rings until nothing is due: a job that hands over to its next alarm goes on. */
async function settle(w: Pick<World, "indexers">): Promise<number> {
  for (let n = 0; ; n++) if ((await w.indexers.ring()) === 0) return n;
}

describe("the index of a Drive", () => {
  it("lists 50,000 files, and then keeps up from the change list alone", async () => {
    const w = await driveWorld(50_000);
    expect((await w.files()).index).toMatchObject({ state: "listing", files: null });
    await settle(w);
    const root = await w.files();
    expect(root.index).toMatchObject({ state: "ready", files: 50_000, error: null });
    expect(root.entries).toEqual([{ kind: "folder", name: "Holidays/" }]);
    expect(names(await w.files("?prefix=Holidays/&limit=2"))).toEqual(["Holidays/IMG_00000.jpg", "Holidays/IMG_00001.jpg"]);

    const [first] = [...w.drive.files.values()].filter((f) => f.name === "IMG_00000.jpg");
    w.drive.add({ name: "new.jpg", parents: [w.folder.id] });
    // As a person would put it in the trash.
    w.drive.add({ ...first!, trashed: true });
    w.calls.length = 0;
    pass(LOOK);
    const started = performance.now();
    await settle(w);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(w.calls.filter((c) => c.endsWith("/changes"))).toHaveLength(1);
    expect(w.calls.filter((c) => c === "list files")).toEqual([]);
    const after = await w.files("?prefix=Holidays/&limit=1");
    expect([names(after), after.index.files]).toEqual([["Holidays/IMG_00001.jpg"], 50_000]);
  }, 60_000);

  it("goes on where it was after a restart, and catches what was written meanwhile", async () => {
    const w = await driveWorld(5000);
    let pages = 0;
    w.hook.before = (url) => {
      if (!isListing(url)) return;
      pages++;
      pass(3 * 60 * 1000); // slow: each alarm has time for two pages
      if (pages === 3) w.drive.add({ name: "AAA.jpg", parents: [w.folder.id] });
    };
    let alarms = 0;
    for (; (await w.files()).index.state !== "ready"; alarms++) {
      // Each alarm runs in a new object, as after an eviction.
      const [entry] = [...w.indexers.all.values()];
      entry!.object = new FileIndexer({ storage: entry!.storage } as never, w.env as never) as never;
      await w.indexers.ring();
      expect(alarms).toBeLessThan(10);
    }
    expect(alarms).toBeGreaterThan(1);
    expect(pages).toBeLessThanOrEqual(6);
    const all = await w.files("?prefix=Holidays/&limit=1");
    expect([names(all), all.index.files]).toEqual([["Holidays/AAA.jpg"], 5001]);
  });

  it("shares a listing of very many pages between alarms", async () => {
    const w = await driveWorld(0);
    let pages = 0;
    w.hook.before = (url) => {
      if (!isListing(url)) return undefined;
      pass(1000); // or the governor would make this test wait for its turns
      return ++pages < 300 ? Response.json({ files: [], nextPageToken: "more" }) : undefined;
    };
    await w.indexers.ring();
    expect(pages).toBeLessThanOrEqual(SLICE_PAGES);
    expect(await settle(w)).toBe(2);
    expect((await w.files()).index).toMatchObject({ state: "ready", error: null });
  });

  it.each([[400, "invalid"], [404, "notFound"]])("lists again when the provider forgot the cursor (%i)", async (status, reason) => {
    const w = await driveWorld(3);
    await settle(w);
    w.drive.files.delete([...w.drive.files.values()].find((f) => f.name === "IMG_00001.jpg")!.id);
    w.hook.before = (url) => (url.pathname === "/drive/v3/changes" ? driveError(status, reason) : undefined);
    pass(LOOK);
    w.calls.length = 0;
    await settle(w);
    expect(names(await w.files("?prefix=Holidays/"))).toEqual(["Holidays/IMG_00000.jpg", "Holidays/IMG_00002.jpg"]);
    // It refuses the new cursor too: listed once, not over and over, and then daily.
    expect(w.calls.filter((c) => c === "list files")).toHaveLength(1);
    pass(LOOK);
    await settle(w);
    expect(w.calls.filter((c) => c === "list files")).toHaveLength(1);
    w.hook.before = undefined;
    pass(DAY);
    await settle(w);
    w.drive.add({ name: "new.jpg", parents: [w.folder.id] });
    pass(LOOK);
    await settle(w);
    expect(w.calls.filter((c) => c === "list files")).toHaveLength(2);
    expect((await w.files()).index.files).toBe(3);
  });

  it("says why it is behind, keeps what it knows, and tries again", async () => {
    const w = await driveWorld(3);
    await settle(w);
    w.hook.before = () => Response.json({ error: { code: 500 } }, { status: 500 });
    pass(LOOK);
    await w.indexers.ring();
    const behind = await w.files("?prefix=Holidays/");
    expect(behind.index.error).toMatch(/^unavailable: /);
    expect(behind.entries).toHaveLength(3);
    w.hook.before = undefined;
    pass(3 * 60 * 1000);
    await settle(w);
    expect((await w.files()).index.error).toBeNull();
  });
});

describe("the index of a bucket, which has no change list", () => {
  const put = (w: World, con: StorageConnection, key: string) => w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?key=${key}`, { method: "PUT", body: "x" });
  const list = async (w: World, con: StorageConnection) => data<ConnectionFiles>(await w.call(`/storage/connections/${con.id}/files`));

  it("is listed daily, or when asked", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    await put(w, con, "a.jpg");
    await settle(w);
    expect(names(await list(w, con))).toEqual(["a.jpg"]);
    await put(w, con, "b.jpg");
    w.s3.requests.length = 0;
    pass(LOOK);
    await settle(w);
    expect(w.s3.requests).toEqual([]);
    expect((await w.call(`/storage/connections/${con.id}/files:refresh`, "POST")).status).toBe(202);
    await settle(w);
    expect(names(await list(w, con))).toEqual(["a.jpg", "b.jpg"]);
    w.s3.objects.delete("c1/a.jpg");
    pass(DAY + LOOK);
    await settle(w);
    expect(names(await list(w, con))).toEqual(["b.jpg"]);
  });

  it("is left alone while paused, and dropped with the connection", async () => {
    const w = await hubWorld();
    await w.connect();
    const con = await w.connect({ role: "backup" });
    await put(w, con, "a.jpg");
    await settle(w);
    await w.call(`/storage/connections/${con.id}`, "PATCH", { state: "paused" });
    expect(await errorCode(await w.call(`/storage/connections/${con.id}/files:refresh`, "POST"))).toEqual([409, "connection_paused"]);
    w.s3.requests.length = 0;
    pass(DAY + LOOK);
    await settle(w);
    expect(w.s3.requests.filter((r) => r.url.host === "s2.test")).toEqual([]);
    expect((await w.call(`/storage/connections/${con.id}`, "DELETE")).status).toBe(200);
    await settle(w);
    const left = await (w.env.DB_IDX_00 as D1Database).prepare("SELECT count(*) AS n FROM storage_file WHERE connection_id = ?").bind(con.id).first<{ n: number }>();
    expect(left!.n).toBe(0);
    expect([...w.indexers.all.values()].filter((e) => e.storage.data.size === 0)).toHaveLength(1);
  });

  it("is for owners and admins of that workspace", async () => {
    const w = await hubWorld();
    const con = await w.connect();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    for (const [path, method] of [["files", "GET"], ["files:refresh", "POST"]] as const) {
      const at = `/storage/connections/${con.id}/${path}`;
      expect((await w.call(at, method, undefined, "usr_viewer")).status).toBe(403);
      expect((await w.call(at, method, undefined, "usr_stranger")).status).toBe(404);
      expect((await w.call(at, method, undefined, "usr_owner", OTHER_ORG)).status).toBe(404);
      expect((await w.call(at, method, undefined, "usr_admin")).status).toBeLessThan(300);
    }
    expect(await errorCode(await w.call(`/storage/connections/${con.id}/files?limit=0`))).toEqual([400, "validation_failed"]);
    expect(await errorCode(await w.call(`/storage/connections/${con.id}/files?cursor=%25`))).toEqual([400, "validation_failed"]);
  });
});

describe("browsing folders", () => {
  const ctxOf = async (): Promise<[World, TenantContext]> => {
    const w = await hubWorld();
    return [w, (await contextForTenant(w.env as never, w.tenantId, "t"))!];
  };
  const file = (name: string, ref = name): IndexedFile => ({ ref, name, sizeBytes: 1, checksum: null, checksumKind: "etag", modifiedAt: null });

  it("agrees with a plain reading of the names, whatever they are and however it is paged", async () => {
    const [, ctx] = await ctxOf();
    const index = new FileIndex(d1(photosIndexManifest), ctx, "con_a");
    const parts = ["a", "a b", "a'", "%", "_", "é", "日本", "😀", "Z", "a0", "a.", "."];
    let seed = 7;
    const pick = () => parts[(seed = (seed * 1103515245 + 12345) % 2147483648) % parts.length]!;
    const all = [...new Set(Array.from({ length: 400 }, (_, i) => Array.from({ length: 1 + (i % 3) }, pick).join("/")))];
    await index.save(all.map((n) => file(n)), 1);
    const plain = (prefix: string) => {
      const at = prefix.lastIndexOf("/") + 1;
      return [...new Set(all.filter((n) => n.startsWith(prefix)).map((n) => (n.indexOf("/", at) < 0 ? n : n.slice(0, n.indexOf("/", at) + 1))))].sort();
    };
    for (const prefix of ["", "a/", "a", "😀/", "日本/é/", "%/", "none/"]) {
      for (const limit of [1, 3, 500]) {
        const got: string[] = [];
        let after: string | null = null;
        do {
          const page: Awaited<ReturnType<FileIndex["browse"]>> = await index.browse(prefix, { after, limit });
          got.push(...page.lines.map((l) => l.name));
          after = page.after;
        } while (after !== null);
        expect(got.sort()).toEqual(plain(prefix));
      }
    }
  });

  it("shows two files of one name, and only this connection's and tenant's", async () => {
    const [w, ctx] = await ctxOf();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const other = (await contextForTenant(w.env as never, (await w.control.prepare("SELECT id FROM photos_tenant WHERE org_id = ?").bind(OTHER_ORG).first<{ id: string }>())!.id, "t"))!;
    const db = d1(photosIndexManifest);
    const index = new FileIndex(db, ctx, "con_a");
    await index.save([file("x.jpg", "id1"), file("x.jpg", "id2")], 1);
    await new FileIndex(db, ctx, "con_b").save([file("b.jpg")], 1);
    await new FileIndex(db, other, "con_a").save([file("theirs.jpg")], 1);
    expect((await index.browse("", { limit: 10 })).lines.map((l) => l.kind === "file" && l.ref)).toEqual(["id1", "id2"]);
    while (!(await index.sweep(null)));
    expect(await new FileIndex(db, other, "con_a").count()).toBe(1);
    expect(await new FileIndex(db, ctx, "con_b").count()).toBe(1);
  });

  it("forgets a file, or all of a folder and nothing beside it", async () => {
    const [, ctx] = await ctxOf();
    const index = new FileIndex(d1(photosIndexManifest), ctx, "con_a");
    await index.save(["/a/1", "/a/2", "/a", "/ab", "/b"].map((n) => file(n)), 1);
    await index.forget([{ pathPrefix: "/a/" }, { path: "/b" }]);
    expect(await index.count()).toBe(2);
  });

  it("sweeps more than one statement takes", async () => {
    const [, ctx] = await ctxOf();
    const index = new FileIndex(d1(photosIndexManifest), ctx, "con_a");
    await index.save(Array.from({ length: 11_000 }, (_, i) => file(`f${i}`)), 1);
    await index.save([file("f1")], 2);
    expect([await index.sweep(2), await index.sweep(2), await index.sweep(2)]).toEqual([false, false, true]);
    expect(await index.count()).toBe(1);
  });
});

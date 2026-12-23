import type { ConnectionFiles, StorageConnection, StorageTransfer } from "@saas/contracts/photos";
import { TransferQueue } from "@storage-hub-worker/transfer-queue";
import { fakeBox } from "../../storage-adapters/src/fakes/box";
import { fakeDrive } from "../../storage-adapters/src/fakes/drive";
import { fakeDropbox } from "../../storage-adapters/src/fakes/dropbox";
import { fakeOneDrive } from "../../storage-adapters/src/fakes/onedrive";
import { fakeS3 } from "../../storage-adapters/src/fakes/s3";
import { data, errorCode, hubWorld, ORG, OTHER_ORG, pass, restoreGlobals } from "./hub-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

const HOUR = 60 * 60 * 1000;
const PHOTO = "the bytes of the photo";
const sha256 = async (s: string) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))).toString("hex");

/** Two buckets, a Dropbox, a OneDrive and a Google Drive, each its own storage. */
async function world() {
  const w = await hubWorld();
  const buckets = { "a.test": fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" }), "b.test": fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" }) };
  const dropbox = fakeDropbox({ token: "good" });
  const onedrive = fakeOneDrive({ token: "good" });
  const drive = fakeDrive({ token: "good", scope: "full" });
  const box = fakeBox({ token: "good" });
  /** Runs before each request to a provider; can throw. */
  const hook: { before?: ((url: URL, method: string) => void) | undefined } = {};
  globalThis.fetch = (async (u: string, i?: RequestInit) => {
    const url = new URL(u);
    hook.before?.(url, i?.method ?? "GET");
    const bucket = buckets[url.host as keyof typeof buckets];
    if (bucket) return bucket.fetchFn(u, i);
    if (url.host.includes("dropbox")) return dropbox.fetchFn(u, i);
    if (url.host.includes("box")) return box.fetchFn(u, i);
    if (url.host.includes("google")) return drive.fetchFn(u, i);
    return onedrive.fetchFn(u, i);
  }) as typeof fetch;
  let grants = 0;
  const s3 = (host: string, over: Record<string, unknown> = {}) => w.connect({ label: host, rootPath: "pix", credentials: { endpoint: `https://${host}`, bucket: "photos", accessKeyId: "AKIAGOOD", secretAccessKey: "secret-secret" }, ...over });
  const oauth = async (provider: string, access = "app") => {
    const ref = `isc_${String(++grants).padStart(32, "f")}`;
    w.credentials.set(`${ORG}:${ref}`, { kind: "oauth", provider, accessToken: "good", facts: { accountEmail: `${provider}@example.com`, access } });
    return data<StorageConnection>(await w.call("/storage/connections", "POST", { provider, integrationRef: ref }));
  };
  const put = async (con: StorageConnection, key: string, body = PHOTO) => (await data<{ path: string }>(await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?key=${encodeURIComponent(key)}`, { method: "PUT", body }))).path;
  const index = async () => {
    while ((await w.indexers.ring()) > 0);
  };
  const files = async (con: StorageConnection, prefix = "") => (await data<ConnectionFiles>(await w.call(`/storage/connections/${con.id}/files?prefix=${encodeURIComponent(prefix)}`))).entries;
  const start = (kind: string, from: StorageConnection, to: StorageConnection, list: { ref: string; name?: string }[], actor?: string, org?: string) => w.call("/storage/transfers", "POST", { kind, fromConnectionId: from.id, toConnectionId: to.id, files: list }, actor, org);
  const list = async () => data<StorageTransfer[]>(await w.call("/storage/transfers"));
  /** Rings the queue until nothing is left to do, hours of waiting included. */
  const finish = async () => {
    for (let i = 0; i < 40; i++) {
      while ((await w.queue.ring()) > 0);
      if ((await list()).every((t) => ["done", "failed", "canceled"].includes(t.state))) return;
      pass(HOUR + 1000);
    }
    throw new Error("the queue never finished");
  };
  /** Records a file as a copy of a photo. */
  const hold = async (con: StorageConnection, path: string, over: { asset?: string; sha?: string; lockedUntil?: number } = {}) => {
    const db = w.env.DB_IDX_00 as D1Database;
    const asset = over.asset ?? "ast_00000000000000000000000001";
    const id = `rep_${String((await db.prepare("SELECT count(*) AS n FROM photos_replica").first<{ n: number }>())!.n + 1).padStart(26, "0")}`;
    await db.prepare("INSERT OR IGNORE INTO photos_asset (id, tenant_id, library_id, owner_id, checksum_sha1, kind, mime, size_bytes, taken_at, created_at, updated_at) VALUES (?, ?, 'lib_1', 'usr_owner', ?, 'image', 'image/jpeg', 5, 1, 1, 1)").bind(asset, w.tenantId, asset.slice(4).padStart(40, "0")).run();
    await db
      .prepare("INSERT INTO photos_replica (id, tenant_id, asset_id, connection_id, path, checksum_kind, sha256, size_bytes, state, locked_until, created_at) VALUES (?, ?, ?, ?, ?, 'etag', ?, ?, 'ok', ?, 1)")
      .bind(id, w.tenantId, asset, con.id, path, over.sha ?? (await sha256(PHOTO)), PHOTO.length, over.lockedUntil ?? null)
      .run();
    return id;
  };
  const replica = async (id: string) => (await (w.env.DB_IDX_00 as D1Database).prepare("SELECT connection_id, path, checksum_kind, state FROM photos_replica WHERE id = ?").bind(id).first<{ connection_id: string; path: string; checksum_kind: string; state: string }>())!;
  const readAt = async (connectionId: string, path: string) => {
    const r = await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${connectionId}/objects?path=${encodeURIComponent(path)}`);
    return r.ok ? r.text() : null;
  };
  return { ...w, buckets, dropbox, onedrive, drive, hook, s3: s3, oauth, put, index, files, start, list, finish, hold, replica, readAt };
}

describe("copying between providers", () => {
  it("proves a Dropbox to OneDrive copy by OneDrive's checksum before it says done", async () => {
    const w = await world();
    const [from, to] = [await w.oauth("dropbox"), await w.oauth("onedrive")];
    const ref = await w.put(from, "2024/a.jpg");
    await w.index();
    const res = await w.start("copy", from, to, [{ ref }]);
    expect(res.status).toBe(202);
    expect((await data<StorageTransfer[]>(res))[0]).toMatchObject({ kind: "copy", state: "queued", from: { ref, name: "2024/a.jpg" }, to: { name: "2024/a.jpg" }, sizeBytes: PHOTO.length, verifiedBy: null });
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "done", verifiedBy: "provider", attempts: 1, error: null, finishedAt: expect.any(String) });
    expect(await w.readAt(from.id, ref)).toBe(PHOTO);
    await w.index();
    const [copy] = await w.files(to, "2024/");
    expect(copy).toMatchObject({ kind: "file", name: "2024/a.jpg", checksumKind: "quickxor" });
    expect(await w.readAt(to.id, copy!.kind === "file" ? copy!.ref : "")).toBe(PHOTO);
  });

  it("shows a copy on a bucket at once, and counts its bytes", async () => {
    const w = await world();
    const [from, to] = [await w.oauth("dropbox"), await w.s3("a.test")];
    const ref = await w.put(from, "a.jpg");
    await w.index();
    await w.start("copy", from, to, [{ ref, name: "Trips/a.jpg" }]);
    await w.finish();
    expect((await w.files(to, "Trips/")).map((e) => e.name)).toEqual(["Trips/a.jpg"]);
    await w.call(`/storage/connections/${to.id}`, "PATCH", { capBytes: PHOTO.length + 5 });
    const other = await w.put(from, "b.jpg");
    await w.call(`/storage/connections/${from.id}/files:refresh`, "POST");
    await w.index();
    await w.start("copy", from, to, [{ ref: other }]);
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/^quota_exceeded/) });
  });
});

describe("moving a photo's copy", () => {
  const setUp = async () => {
    const w = await world();
    const [from, to] = [await w.s3("a.test"), await w.s3("b.test", { role: "backup" })];
    const ref = await w.put(from, "2024/a.jpg");
    await w.index();
    const id = await w.hold(from, ref);
    return { ...w, from, to, ref, id };
  };

  it("points the photo at the new copy, and then removes the old one", async () => {
    const w = await setUp();
    await w.start("move", w.from, w.to, [{ ref: w.ref }]);
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "done" });
    const now = await w.replica(w.id);
    expect(now).toMatchObject({ connection_id: w.to.id, state: "ok" });
    expect(await w.readAt(w.to.id, now.path)).toBe(PHOTO);
    expect(w.buckets["a.test"].objects.size).toBe(0);
    expect(await w.files(w.from)).toEqual([]);
    const change = await (w.env.DB_IDX_00 as D1Database).prepare("SELECT entity, entity_id FROM photos_change ORDER BY seq DESC").first();
    expect(change).toEqual({ entity: "replica", entity_id: w.id });
    expect((await w.events()).at(-1)).toMatchObject({ type: "storage.transfer.requested", actor_id: "usr_owner" });
  });

  it("never loses it, wherever it is cut off", async () => {
    /** Runs a move that dies at its nth call to a provider or the database; false once it has fewer calls. */
    const dieAt = async (n: number): Promise<boolean> => {
      const w = await setUp();
      let calls = 0;
      let dead = false;
      const alive = () => {
        if (dead || ++calls === n) {
          dead = true;
          throw new Error("cut off");
        }
      };
      // A batch runs its statements in one transaction, so dying at one undoes it.
      const wrap = (db: D1Database): D1Database => {
        const st = (s: D1PreparedStatement): D1PreparedStatement => ({ bind: (...p: unknown[]) => st(s.bind(...p)), all: async () => (alive(), s.all()), first: async () => (alive(), s.first()), run: async () => (alive(), s.run()) }) as never;
        return { prepare: (sql: string) => st(db.prepare(sql)), batch: (list: D1PreparedStatement[]) => db.batch(list) } as never;
      };
      await w.start("move", w.from, w.to, [{ ref: w.ref }]);
      const [entry] = [...w.queue.all.values()];
      const dying = { ...w.env, DB_CONTROL: wrap(w.env.DB_CONTROL as D1Database), DB_IDX_00: wrap(w.env.DB_IDX_00 as D1Database) };
      w.hook.before = alive;
      entry!.object = new TransferQueue({ storage: entry!.storage } as never, dying as never) as never;
      entry!.storage.alarmAt = null;
      await entry!.object.alarm!().catch(() => undefined);
      const reached = dead;
      w.hook.before = undefined;

      // Whatever happened, the photo's record names a file that holds the photo.
      const mid = await w.replica(w.id);
      expect([n, await w.readAt(mid.connection_id, mid.path)]).toEqual([n, PHOTO]);

      // The runtime rings an alarm that failed again, in a new object.
      entry!.object = new TransferQueue({ storage: entry!.storage } as never, w.env as never) as never;
      entry!.storage.alarmAt ??= Date.now();
      await w.finish();
      expect([n, (await w.list())[0]]).toMatchObject([n, { state: "done" }]);
      const end = await w.replica(w.id);
      expect([n, end.connection_id, await w.readAt(end.connection_id, end.path)]).toEqual([n, w.to.id, PHOTO]);
      expect([n, w.buckets["a.test"].objects.size, w.buckets["b.test"].objects.size]).toEqual([n, 0, 1]);
      return reached;
    };
    let n = 1;
    while (await dieAt(n)) n++;
    expect(n).toBeGreaterThan(30);
  }, 60_000);

  it("takes a photo's copy to Box, whose SHA-1 the photo's record can only hold as a tag", async () => {
    const w = await setUp();
    const box = await w.oauth("box");
    await w.start("move", w.from, box, [{ ref: w.ref }]);
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "done", verifiedBy: "provider" });
    const now = await w.replica(w.id);
    expect(now).toMatchObject({ connection_id: box.id, checksum_kind: "etag", state: "ok" });
    expect(await w.readAt(box.id, now.path)).toBe(PHOTO);
  });

  it("refuses to make two copies into one, and to move a locked one", async () => {
    const w = await setUp();
    await w.hold(w.to, await w.put(w.to, "other.jpg"));
    await w.start("move", w.from, w.to, [{ ref: w.ref }]);
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/^copy_there/) });
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_replica SET locked_until = ? WHERE id = ?").bind(Date.now() + 1000 * HOUR, w.id).run();
    await w.start("move", w.from, w.to, [{ ref: w.ref }]);
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/^locked/) });
    expect(await w.readAt(w.from.id, w.ref)).toBe(PHOTO);
  });

  it("does not pass on a copy that is not the photo that was uploaded", async () => {
    const w = await setUp();
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_replica SET sha256 = ? WHERE id = ?").bind(await sha256("something else"), w.id).run();
    await w.start("move", w.from, w.to, [{ ref: w.ref }]);
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/^source_damaged/) });
    expect([w.buckets["a.test"].objects.size, w.buckets["b.test"].objects.size, (await w.replica(w.id)).connection_id]).toEqual([1, 0, w.from.id]);
  });
});

describe("files that could be lost by moving them", () => {
  it("two of one name: the first gets it, the second stays where it is", async () => {
    const w = await world();
    const [from, to] = [await w.oauth("google-drive", "full"), await w.s3("a.test")];
    const made = ["one", "two"].map((b) => w.drive.add({ name: "a.jpg", body: new TextEncoder().encode(b) }));
    await w.index();
    await w.call(`/storage/connections/${from.id}/files:refresh`, "POST");
    await w.index();
    await w.start("move", from, to, made.map((f) => ({ ref: f.id })));
    await w.finish();
    expect((await w.list()).map((t) => [t.state, t.error?.split(":")[0]]).sort()).toEqual([["done", undefined], ["failed", "name_taken"]]);
    const left = made.filter((f) => w.drive.files.has(f.id)).map((f) => new TextDecoder().decode(f.body));
    const moved = [...w.buckets["a.test"].objects.values()].map((o) => new TextDecoder().decode(o.body));
    expect([...left, ...moved].sort()).toEqual(["one", "two"]);
  });

  it("one bucket behind two connections: the only file there is not removed", async () => {
    const w = await world();
    const [from, to] = [await w.s3("a.test"), await w.s3("b.test")];
    // Not noticed when it was connected (that is refused): the second is another name for the first.
    w.buckets["b.test"] = w.buckets["a.test"];
    const ref = await w.put(from, "a.jpg");
    await w.index();
    await w.start("move", from, to, [{ ref }]);
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/^name_taken/) });
    expect(await w.readAt(from.id, ref)).toBe(PHOTO);
  });

  it("one that was changed while it was copied", async () => {
    const w = await world();
    const [from, to] = [await w.s3("a.test"), await w.s3("b.test")];
    const ref = await w.put(from, "a.jpg");
    await w.index();
    await w.start("move", from, to, [{ ref }]);
    w.hook.before = (url, method) => {
      if (url.host !== "b.test" || method !== "PUT") return;
      const o = w.buckets["a.test"].objects.get(ref)!;
      w.buckets["a.test"].objects.set(ref, { ...o, body: new TextEncoder().encode("edited"), etag: "edited" });
    };
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/^source_changed/) });
    expect(await w.readAt(from.id, ref)).toBe("edited");
  });
});

describe("the queue", () => {
  it("tries again after an outage, and gives up in the end", async () => {
    const w = await world();
    const [from, to] = [await w.s3("a.test"), await w.s3("b.test")];
    const ref = await w.put(from, "a.jpg");
    await w.index();
    let down = 3;
    w.hook.before = (url, method) => {
      if (url.host === "b.test" && method === "PUT" && down-- > 0) throw new TypeError("network");
    };
    await w.start("copy", from, to, [{ ref }]);
    await w.queue.ring();
    expect((await w.list())[0]).toMatchObject({ state: "queued", attempts: 1, error: expect.stringMatching(/^unavailable/), nextTryAt: expect.any(String) });
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ state: "done", attempts: 4, error: null });

    down = Infinity;
    await w.start("copy", from, to, [{ ref, name: "b.jpg" }]);
    await w.finish();
    const failed = (await w.list())[0]!;
    expect(failed).toMatchObject({ state: "failed", attempts: 8 });
    down = 0;
    expect((await w.call(`/storage/transfers/${failed.id}:retry`, "POST")).status).toBe(200);
    await w.finish();
    expect((await w.list())[0]).toMatchObject({ id: failed.id, state: "done" });
  });

  it("takes the most urgent first", async () => {
    const w = await world();
    const [from, to] = [await w.s3("a.test"), await w.s3("b.test")];
    const refs = [];
    for (let i = 0; i < 8; i++) refs.push({ ref: await w.put(from, `f${i}.jpg`) });
    await w.index();
    const made = await data<StorageTransfer[]>(await w.start("copy", from, to, refs));
    await w.control.prepare("UPDATE storage_transfer SET priority = 5, kind = 'repair' WHERE id = ?").bind(made[7]!.id).run();
    await w.control.prepare("UPDATE storage_transfer SET priority = 9, kind = 'rebalance' WHERE id = ?").bind(made[0]!.id).run();
    // The order they are started in. Three run at once, so the order of their
    // requests is nobody's to promise.
    const started: string[] = [];
    const db = w.env.DB_CONTROL as D1Database;
    w.env.DB_CONTROL = {
      batch: (l: D1PreparedStatement[]) => db.batch(l),
      prepare: (sql: string) => {
        const st = db.prepare(sql);
        return Object.assign(Object.create(st) as D1PreparedStatement, {
          bind: (...p: unknown[]) => {
            if (sql.startsWith("UPDATE storage_transfer SET state = ?, attempts") && p[0] === "running") started.push(String(p.find((x) => typeof x === "string" && x.startsWith("trf_"))));
            return st.bind(...p);
          },
        });
      },
    } as unknown as D1Database;
    await w.finish();
    const ids = made.map((t) => t.id);
    expect(started).toEqual([ids[7], ...ids.slice(1, 7).sort(), ids[0]]);
  });

  it("can be told not to start one", async () => {
    const w = await world();
    const [from, to] = [await w.s3("a.test"), await w.s3("b.test")];
    const ref = await w.put(from, "a.jpg");
    await w.index();
    const [t] = await data<StorageTransfer[]>(await w.start("copy", from, to, [{ ref }]));
    expect(await data(await w.call(`/storage/transfers/${t!.id}:cancel`, "POST"))).toMatchObject({ state: "canceled" });
    await w.finish();
    expect(w.buckets["b.test"].objects.size).toBe(0);
    expect(await errorCode(await w.call(`/storage/transfers/${t!.id}:cancel`, "POST"))).toEqual([409, "conflict"]);
    expect(await errorCode(await w.call(`/storage/transfers/${t!.id}:retry`, "POST"))).toEqual([409, "conflict"]);
  });

  it("takes only what makes sense, from owners and admins of that workspace", async () => {
    const w = await world();
    const [from, to] = [await w.s3("a.test"), await w.s3("b.test")];
    const ref = await w.put(from, "a.jpg");
    await w.index();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const theirs = await w.connect({ credentials: { endpoint: "https://b.test", bucket: "photos", accessKeyId: "AKIAGOOD", secretAccessKey: "secret-secret" } }, "usr_owner", OTHER_ORG);
    expect((await w.start("copy", from, to, [{ ref }], "usr_viewer")).status).toBe(403);
    expect((await w.call("/storage/transfers", "GET", undefined, "usr_viewer")).status).toBe(403);
    expect(await errorCode(await w.start("copy", from, to, [{ ref }], "usr_owner", OTHER_ORG))).toEqual([404, "not_found"]);
    expect(await errorCode(await w.start("copy", from, theirs, [{ ref }]))).toEqual([404, "not_found"]);
    expect(await errorCode(await w.start("copy", from, to, [{ ref: "pix/none.jpg" }]))).toEqual([404, "file_not_found"]);
    expect(await errorCode(await w.start("copy", from, from, [{ ref }]))).toEqual([400, "validation_failed"]);
    expect(await errorCode(await w.start("copy", from, to, [{ ref }, { ref }]))).toEqual([400, "validation_failed"]);
    expect(await errorCode(await w.start("upload", from, to, [{ ref }]))).toEqual([400, "validation_failed"]);
    await w.call(`/storage/connections/${from.id}`, "PATCH", { mode: "ro" });
    expect(await errorCode(await w.start("move", from, to, [{ ref }]))).toEqual([409, "connection_read_only"]);
    const [t] = await data<StorageTransfer[]>(await w.start("copy", from, to, [{ ref }], "usr_admin"));
    expect((await w.call(`/storage/transfers/${t!.id}:cancel`, "POST", undefined, "usr_owner", OTHER_ORG)).status).toBe(404);
    expect(await data(await w.call("/storage/transfers", "GET", undefined, "usr_owner", OTHER_ORG))).toEqual([]);
  });
});

it("repairs a copy where it is, and writes it anew when it is gone", async () => {
  const w = await world();
  const con = await w.oauth("google-drive");
  const path = await w.put(con, "2024/05/ast_1.jpg", "bad");
  const again = async () => data<{ path: string }>(await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects?key=2024/05/ast_1.jpg&path=${path}`, { method: "PUT", body: PHOTO }));
  expect((await again()).path).toBe(path);
  expect(await w.readAt(con.id, path)).toBe(PHOTO);
  w.drive.files.delete(path);
  const fresh = await again();
  expect(fresh.path).not.toBe(path);
  expect(await w.readAt(con.id, fresh.path)).toBe(PHOTO);
});

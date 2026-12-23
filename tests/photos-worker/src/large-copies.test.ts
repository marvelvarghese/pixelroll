import type { StorageConnection, StorageTransfer } from "@saas/contracts/photos";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { TransferQueue } from "@storage-hub-worker/transfer-queue";
import { contextForTenant, fileIndex } from "@saas/photos-db";
import { createHash } from "node:crypto";
import { data, errorCode, hubWorld, pass, restoreGlobals } from "./hub-world";

// Copies and moves of files too large for one alarm: the queue hands them to an
// UploadSession and looks in until they are there. A test's "large" is 1 MB.

const MIB = 1024 * 1024;
const usual = TransferQueue.largeFrom;
const realWarn = console.warn;
beforeEach(() => {
  TransferQueue.largeFrom = MIB;
  console.warn = () => undefined;
});
afterEach(() => {
  TransferQueue.largeFrom = usual;
  console.warn = realWarn;
  restoreGlobals();
});

const file = sampleBytes(16 * MIB + 5, 61);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const object = (body: Uint8Array) => ({ body, etag: createHash("md5").update(body).digest("hex"), meta: {}, at: 1_790_000_000_000 });

async function world() {
  const w = await hubWorld();
  const [a, b] = [await w.connect(), await w.connect()];
  const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
  w.s3.objects.set("c1/clips/long.mov", object(file));
  await fileIndex(w.env as never, ctx, a.id).save([{ ref: "c1/clips/long.mov", name: "clips/long.mov", sizeBytes: file.byteLength, checksum: "x", checksumKind: "etag", modifiedAt: 1 }], 1);
  const start = (kind: "copy" | "move", from: StorageConnection = a, to: StorageConnection = b) => w.call("/storage/transfers", "POST", { kind, fromConnectionId: from.id, toConnectionId: to.id, files: [{ ref: "c1/clips/long.mov" }] });
  const list = async () => data<StorageTransfer[]>(await w.call("/storage/transfers"));
  /** One look by the queue, and what the sessions do until the next. */
  const round = async () => {
    await w.queue.ring();
    for (let i = 0; i < 6 && (await w.uploads.ring()); i++) pass(1);
    pass(2 * 60_000 + 1);
  };
  const finish = async (rounds = 12) => {
    for (let i = 0; i < rounds && !(await list()).every((t) => ["done", "failed", "canceled"].includes(t.state)); i++) await round();
    return (await list())[0]!;
  };
  const used = async () => Object.fromEntries([...[...w.ledgers.all.values()][0]!.storage.data].filter(([k]) => k.startsWith("con:")).map(([k, v]) => [k.slice(4), (v as { usedBytes: number }).usedBytes]));
  const reserved = () => [...[...w.ledgers.all.values()][0]!.storage.data.keys()].filter((k) => k.startsWith("rsv:")).length;
  const kept = () => [...w.queue.all.values()].flatMap((q) => [...q.storage.data.keys()].filter((k) => k.startsWith("large:"))).length;
  /** The SHA-256 of what is there, and never the bytes: Jest would print them all. */
  const at = (key: string) => {
    const o = w.s3.objects.get(key);
    return o ? sha(o.body) : null;
  };
  return { ...w, a, b, start, list, round, finish, used, reserved, kept, at };
}

it("copies a file over many alarms, proves it, and lets go of it", async () => {
  const w = await world();
  expect((await w.start("copy")).status).toBe(202);
  await w.queue.ring();
  expect(await w.list()).toMatchObject([{ state: "queued" }]);
  expect(w.reserved()).toBe(1);
  expect(await w.finish()).toMatchObject({ state: "done", error: null });
  expect(w.at("c2/clips/long.mov")).toBe(sha(file));
  expect(w.at("c1/clips/long.mov")).toBe(sha(file));
  expect([(await w.used())[w.b.id], w.reserved(), w.kept(), w.s3.uploads.size]).toEqual([file.byteLength, 0, 0, 0]);
  // Weeks later nothing comes for the copy, which no photo names.
  pass(20 * 86_400_000);
  await w.uploads.ring();
  expect(w.at("c2/clips/long.mov")).toBe(sha(file));
  expect(await w.control.prepare("SELECT sha256, verified_by FROM storage_transfer_file").first()).toEqual({ sha256: sha(file), verified_by: "reading" });
});

it("moves a photo's file: its record follows the copy, and only then the source goes", async () => {
  const w = await world();
  const db = w.env.DB_IDX_00 as D1Database;
  await db.prepare("INSERT INTO photos_asset (id, tenant_id, library_id, owner_id, checksum_sha1, kind, mime, size_bytes, taken_at, created_at, updated_at) VALUES ('ast_00000000000000000000000001', ?, 'lib_1', 'usr_owner', ?, 'video', 'video/quicktime', 5, 1, 1, 1)").bind(w.tenantId, "0".repeat(40)).run();
  await db.prepare("INSERT INTO photos_replica (id, tenant_id, asset_id, connection_id, path, checksum_kind, sha256, size_bytes, state, created_at) VALUES ('rep_00000000000000000000000001', ?, 'ast_00000000000000000000000001', ?, 'c1/clips/long.mov', 'etag', ?, ?, 'ok', 1)").bind(w.tenantId, w.a.id, sha(file), file.byteLength).run();
  await w.start("move");
  for (let i = 0; i < 12 && (await w.list())[0]!.state !== "done"; i++) {
    await w.round();
    // At every moment the record names a file that is the video.
    const r = (await db.prepare("SELECT path FROM photos_replica").first<{ path: string }>())!;
    expect(w.at(r.path)).toBe(sha(file));
  }
  expect(await w.list()).toMatchObject([{ state: "done" }]);
  expect([w.at("c1/clips/long.mov"), await db.prepare("SELECT connection_id, path FROM photos_replica").first()]).toEqual([null, { connection_id: w.b.id, path: "c2/clips/long.mov" }]);
});

it.each(Array.from({ length: 30 }, (_, i) => i + 1))("is finished when the queue or the session was cut off at call %i to the database", async (at) => {
  // The call fails once, and the object is lost with it.
  const w = await world();
  await w.start("move");
  const db = w.env.DB_CONTROL as { prepare: (sql: string) => unknown };
  const real = db.prepare;
  let n = 0;
  db.prepare = (sql: string) => {
    if (++n === at) throw new Error("cut off");
    return real.call(db, sql);
  };
  for (let i = 0; i < 25; i++) {
    await w.queue.ring().catch(() => {
      for (const q of w.queue.all.values()) q.storage.alarmAt ??= Date.now();
      w.queue.restart();
    });
    for (let j = 0; j < 6; j++) {
      await w.uploads.ring().catch(() => {
        for (const u of w.uploads.all.values()) if (u.storage.data.size) u.storage.alarmAt ??= Date.now();
        w.uploads.restart();
      });
      pass(1);
    }
    pass(62 * 60_000);
  }
  db.prepare = real;
  const [t] = await w.list();
  expect([at, t!.state, t!.error, w.at("c2/clips/long.mov"), w.at("c1/clips/long.mov")]).toEqual([at, "done", null, sha(file), null]);
  expect(w.kept()).toBe(0);
});

/** Until the session has the whole file, and the queue has not looked. */
const copiedNotTaken = async (w: Awaited<ReturnType<typeof world>>) => {
  await w.queue.ring();
  for (let i = 0; i < 6 && (await w.uploads.ring()); i++) pass(1);
  pass(2 * 60_000 + 1);
};

it.each([
  ["the answer to removing the source is lost", "delete"],
  ["the file index does not answer after it", "index"],
  ["the session's answer to letting go is lost", "forget"],
])("keeps the copy of a move when %s, whatever happens to the transfer then", async (_n, what) => {
  for (const then of ["go on", "cancel", "pause"]) {
    const w = await world();
    await w.start("move");
    await copiedNotTaken(w);
    let lost = 0;
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      const res = await real(url, i);
      if (what === "delete" && i?.method === "DELETE" && url.includes("long.mov") && !url.includes("uploadId") && lost++ === 0) throw new TypeError("connection lost");
      return res;
    }) as typeof fetch;
    const index = w.env.DB_IDX_00 as { prepare: (sql: string) => unknown };
    const prepare = index.prepare;
    index.prepare = (sql: string) => {
      if (what === "index" && sql.startsWith("DELETE FROM storage_file") && lost++ === 0) throw new Error("no answer");
      return prepare.call(index, sql);
    };
    const sessions = w.env.UPLOAD_SESSION as { get: (n: string) => { fetch: (u: string, i?: RequestInit) => Promise<Response> } };
    const get = sessions.get;
    sessions.get = (n) => {
      const stub = get(n);
      return { fetch: async (u, i) => {
        const res = await stub.fetch(u, i);
        if (what === "forget" && String(i?.body).includes('"forget"') && lost++ === 0) throw new Error("no answer");
        return res;
      } };
    };
    await w.queue.ring();
    expect(lost).toBeGreaterThan(0);
    const [{ id, state }] = (await w.list()) as [StorageTransfer];
    if (then === "cancel" && state === "queued") await w.call(`/storage/transfers/${id}:cancel`, "POST");
    if (then === "pause") await w.control.prepare("UPDATE storage_connection SET state = 'paused' WHERE id = ?").bind(w.a.id).run();
    await w.finish();
    // Longer than a finished file waits for somebody to claim it.
    pass(30 * 86_400_000);
    for (let i = 0; i < 3; i++) (await w.queue.ring(), await w.uploads.ring(), pass(86_400_000));
    expect([what, then, w.at("c2/clips/long.mov"), w.kept()]).toEqual([what, then, sha(file), 0]);
  }
});

it("does not touch a file that someone else put under the same name meanwhile", async () => {
  for (const how of ["finish", "cancel", "source changes"]) {
    const w = await world();
    await w.start("copy");
    await w.queue.ring();
    const theirs = object(new TextEncoder().encode("somebody's own file"));
    w.s3.objects.set("c2/clips/long.mov", theirs);
    if (how === "cancel") {
      const [{ id }] = (await w.list()) as [StorageTransfer];
      await w.call(`/storage/transfers/${id}:cancel`, "POST");
    }
    if (how === "source changes") w.s3.objects.set("c1/clips/long.mov", object(sampleBytes(file.byteLength + 1, 63)));
    const t = await w.finish();
    await w.queue.ring();
    expect([how, t.state, w.at("c2/clips/long.mov"), w.s3.uploads.size, w.reserved(), w.kept()]).toEqual([how, how === "cancel" ? "canceled" : "failed", sha(theirs.body), 0, 0, 0]);
    if (how === "finish") expect(t.error).toContain("name_taken");
  }
});

it("goes on with a copy when looking in on it fails, however often", async () => {
  const w = await world();
  await w.start("copy");
  await w.queue.ring();
  const sessions = w.env.UPLOAD_SESSION as { get: (n: string) => unknown };
  const get = sessions.get;
  sessions.get = () => ({ fetch: async () => Promise.reject(new Error("the object was reset")) });
  for (let i = 0; i < 12; i++) await w.round();
  expect(await w.list()).toMatchObject([{ state: "queued" }]);
  sessions.get = get;
  expect(await w.finish()).toMatchObject({ state: "done" });
  expect(w.uploads.all.size).toBe(1);
});

it("overwrites nothing, and leaves nothing when it is cancelled on the way", async () => {
  const w = await world();
  w.s3.objects.set("c2/clips/long.mov", object(new Uint8Array(7)));
  await w.start("copy");
  expect(await w.finish()).toMatchObject({ state: "failed" });
  expect(w.at("c2/clips/long.mov")).toBe(sha(new Uint8Array(7)));
  expect(w.reserved()).toBe(0);
  w.s3.objects.delete("c2/clips/long.mov");

  const [{ id }] = (await w.list()) as [StorageTransfer];
  expect((await w.call(`/storage/transfers/${id}:retry`, "POST")).status).toBe(200);
  await w.queue.ring();
  expect(w.s3.uploads.size).toBe(1);
  expect((await w.call(`/storage/transfers/${id}:cancel`, "POST")).status).toBe(200);
  await w.queue.ring();
  expect([w.s3.uploads.size, w.reserved(), w.kept(), w.at("c2/clips/long.mov")]).toEqual([0, 0, 0, null]);
  expect(await w.list()).toMatchObject([{ state: "canceled" }]);
});

it("does not count a changed source as copied, and says when there is no room", async () => {
  const w = await world();
  await w.start("move");
  await w.queue.ring();
  await w.uploads.ring();
  const other = sampleBytes(file.byteLength, 62);
  w.s3.objects.set("c1/clips/long.mov", object(other));
  expect(await w.finish()).toMatchObject({ state: "failed", error: expect.stringContaining("source_changed") });
  expect([w.at("c2/clips/long.mov"), w.at("c1/clips/long.mov")]).toEqual([null, sha(other)]);

  const v = await world();
  expect((await v.call(`/storage/connections/${v.b.id}`, "PATCH", { capBytes: 1000 })).status).toBe(200);
  await v.start("copy");
  expect(await v.finish()).toMatchObject({ state: "failed", error: expect.stringContaining("quota_exceeded") });
  expect(await errorCode(await v.call("/storage/transfers/trf_00000000000000000000000000:cancel", "POST"))).toEqual([404, "not_found"]);
});

it.each(["ours", "theirs", "theirs, of another size"])("knows whose file has the name when the answer to putting it there was lost: %s", async (whose) => {
  // A WebDAV server keeps the pieces after the file is there, so the second try meets it.
  const w = await world();
  const s3 = globalThis.fetch;
  const dav = await w.connectTo("webdav");
  const files = (dav.fake as unknown as { files: Map<string, { body: Uint8Array; rev: number }> }).files;
  const key = "PixelRoll/clips/long.mov";
  const theirs = whose === "theirs" ? sampleBytes(file.byteLength, 64) : new Uint8Array(9);
  let lost = 0;
  globalThis.fetch = (async (url: string, i?: RequestInit) => {
    if (!String(url).startsWith("https://dav.test/")) return s3(url, i);
    const to = new Headers(i?.headers).get("destination");
    const publishes = (i?.method === "MOVE" && to?.endsWith("/clips/long.mov")) || (i?.method === "PUT" && String(url).endsWith("/clips/long.mov"));
    if (!publishes || lost) return dav.fetchFn(url, i);
    lost++;
    if (whose === "ours") await dav.fetchFn(url, i);
    else files.set(key, { body: theirs, rev: 99 });
    throw new TypeError("connection lost");
  }) as typeof fetch;
  await w.start("copy", w.a, { id: dav.id } as StorageConnection);
  const t = await w.finish(20);
  expect(lost).toBe(1);
  expect([t.state, t.error?.split(":")[0] ?? null, sha(files.get(key)!.body)]).toEqual(whose === "ours" ? ["done", null, sha(file)] : ["failed", "name_taken", sha(theirs)]);
  expect([...files.keys()].filter((k) => k.includes(".pixelroll"))).toEqual([]);
});

describe("a finished copy that is given up", () => {
  const key = "PixelRoll/clips/long.mov";
  const setup = async (dav: { noEtag?: boolean }) => {
    const w = await world();
    const s3 = globalThis.fetch;
    const to = await w.connectTo("webdav", dav);
    const net = { down: 0 };
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      if (!String(url).startsWith("https://dav.test/")) return s3(url, i);
      if (net.down > 0 && String(url).endsWith("/clips/long.mov") && net.down--) throw new TypeError("connection lost");
      return to.fetchFn(url, i);
    }) as typeof fetch;
    const files = (to.fake as unknown as { files: Map<string, { body: Uint8Array; rev: number }> }).files;
    await w.start("copy", w.a, { id: to.id } as StorageConnection);
    await copiedNotTaken(w);
    expect(sha(files.get(key)!.body)).toBe(sha(file));
    const cancel = async () => {
      const [{ id }] = (await w.list()) as [StorageTransfer];
      expect((await w.call(`/storage/transfers/${id}:cancel`, "POST")).status).toBe(200);
      await w.queue.ring();
      return (await w.list())[0]!;
    };
    return { ...w, files, net, cancel };
  };
  const theirs = sampleBytes(file.byteLength, 65);

  it.each([["gives no checksums", { noEtag: true }], ["gives them", {}]])("is not taken for another of the same size, where the storage %s", async (_n, dav) => {
    const w = await setup(dav);
    w.files.set(key, { body: theirs, rev: 99 });
    expect(await w.cancel()).toMatchObject({ state: "canceled", error: expect.stringContaining("was left there, because it may not be ours") });
    // Nor by a later alarm.
    for (let i = 0; i < 3; i++) (pass(2 * 86_400_000), await w.uploads.ring());
    expect(sha(w.files.get(key)!.body)).toBe(sha(theirs));
    expect([w.reserved(), w.kept()]).toEqual([0, 0]);
  });

  it("is taken away when it is still ours, however often the storage does not answer first", async () => {
    const w = await setup({});
    w.net.down = 3;
    expect(await w.cancel()).toMatchObject({ state: "canceled", error: null });
    expect(w.files.has(key)).toBe(true);
    for (let i = 0; i < 8; i++) (pass(86_400_000), await w.uploads.ring());
    expect([w.files.has(key), w.reserved()]).toEqual([false, 0]);
  });
});

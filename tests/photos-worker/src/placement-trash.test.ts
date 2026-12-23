import type { StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import { sweepTrash } from "@photos-worker/trash";
import { trashKey } from "@storage-hub-worker/trash";
import { data, errorCode, pass, restoreGlobals } from "./hub-world";
import { placementWorld, type PlacementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const trash = (w: PlacementWorld, name: string) => w.on(name).filter((k) => k.includes("/.photos/trash/"));
const erase = async (w: PlacementWorld, ...ids: string[]) => {
  await w.post("/assets:trash", { assetIds: ids });
  await w.post("/assets:delete", { assetIds: ids });
  await w.settled();
};
const detail = async (w: PlacementWorld, c: StorageConnection) => data<StorageConnectionDetail>(await w.call(`/storage/connections/${c.id}`));
const text = (w: PlacementWorld, name: string, key: string) => new TextDecoder().decode(w.buckets.get(`${name}.test`)!.objects.get(key)!.body);

describe("the trash on each service", () => {
  it("keeps the file of a deleted photo on every connection it was on, for as long as that one says", async () => {
    const w = await placementWorld();
    const [a, b] = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    expect((await w.patch(b, { trashDays: 30 })).id).toBe(b.id);
    const [gone, stays] = [await w.photo({ "x-pixelroll-filename": "Beach day.jpg" }), await w.photo()];
    await w.run();
    await w.settle();
    const used = (await w.connection(a.id)).usedBytes!;
    await erase(w, gone);
    await w.settle();
    for (const n of ["a", "b"]) {
      expect(trash(w, n)).toEqual([expect.stringMatching(/^pix\/\.photos\/trash\/Beach day-[0-9A-Z]{8}\.jpg$/)]);
      expect(text(w, n, trash(w, n)[0]!)).toBe("photo number 1");
      expect(w.on(n).some((k) => k.includes(gone))).toBe(false);
    }
    const size = "photo number 1".length;
    expect((await detail(w, a)).trash).toEqual({ days: 7, files: 1, bytes: size });
    expect((await detail(w, b)).trash).toEqual({ days: 30, files: 1, bytes: size });
    // It still takes up room, and counts.
    const held = () => [...w.buckets.get("a.test")!.objects.values()].reduce((n, o) => n + o.body.byteLength, 0);
    const kept = (await w.connection(a.id)).usedBytes!;
    expect(kept).toBeLessThan(used);
    expect(kept).toBe(held());
    pass(7 * DAY - HOUR);
    await w.settle();
    expect(trash(w, "a")).toHaveLength(1);
    pass(2 * HOUR);
    await w.settle();
    expect([trash(w, "a").length, trash(w, "b").length]).toEqual([0, 1]);
    expect((await w.connection(a.id)).usedBytes).toBe(held());
    pass(23 * DAY);
    await w.settle();
    expect(trash(w, "b")).toEqual([]);
    expect(await w.rows("SELECT * FROM photos_trash_file")).toEqual([]);
    expect((await w.vouched()).get(stays)).toBe(2);
  });

  it("keeps none where that is asked for, and can be emptied by hand", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary", {});
    await w.patch(a, { trashDays: 0 });
    const [x, y] = [await w.photo(), await w.photo()];
    await erase(w, x);
    await w.settle();
    expect(w.on("a").some((k) => k.includes(x) || k.includes("trash"))).toBe(false);
    await w.patch(a, { trashDays: 90 });
    await erase(w, y);
    await w.settle();
    expect(trash(w, "a")).toHaveLength(1);
    const path = `/storage/connections/${a.id}/trash:empty`;
    expect((await w.call(path, "POST", {}, "usr_viewer")).status).toBe(403);
    expect((await w.call(path, "GET")).status).toBe(405);
    expect((await w.call(path, "POST")).status).toBe(202);
    await w.settle();
    expect(w.on("a")).toEqual([]);
    expect((await detail(w, a)).trash).toEqual({ days: 90, files: 0, bytes: 0 });
    for (const trashDays of [-1, 91, 1.5, "7", null]) expect(await errorCode(await w.call(`/storage/connections/${a.id}`, "PATCH", { trashDays }))).toEqual([400, "validation_failed"]);
  });

  it("shorter days hold for what is in it already", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    await erase(w, await w.photo());
    await w.settle();
    pass(2 * DAY);
    await w.settle();
    expect(trash(w, "a")).toHaveLength(1);
    await w.patch(a, { trashDays: 1 });
    await w.settle();
    expect(trash(w, "a")).toEqual([]);
  });

  it("waits for a connection that does not answer, and asks it once, not once for each file", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const ids = [];
    for (let i = 0; i < 12; i++) ids.push(await w.photo());
    await w.settle();
    let asked = 0;
    w.hook.before = (host) => void (host === "a.test" && asked++);
    w.buckets.get("a.test")!.down = true;
    await erase(w, ...ids);
    asked = 0;
    await w.keepers.ring();
    expect(asked).toBeLessThanOrEqual(8);
    expect(await w.rows("SELECT * FROM photos_trash_file")).toHaveLength(12);
    w.buckets.get("a.test")!.down = false;
    await w.settleFor(5);
    expect(trash(w, "a")).toHaveLength(12);
  });

  it("does not touch a file that is not the photo's any more, nor one a photo counts on again", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const [x, y, z] = [await w.photo(), await w.photo(), await w.photo()];
    const [px, py] = [(await w.copies(x))[0]!.path, (await w.copies(y))[0]!.path];
    await w.post("/assets:trash", { assetIds: [x, y] });
    await w.post("/assets:delete", { assetIds: [x, y] });
    // Somebody put another file there; and the other's name was given to a photo that lives.
    w.buckets.get("a.test")!.objects.set(px, { body: new TextEncoder().encode("mine"), etag: "mine", meta: {}, at: 0 });
    await w.rows("UPDATE photos_replica SET path = ? WHERE asset_id = ? RETURNING id", py, z);
    await w.settle();
    pass(8 * DAY);
    await w.settle();
    expect([text(w, "a", px), text(w, "a", py)]).toEqual(["mine", "photo number 2"]);
    expect(await w.rows("SELECT * FROM photos_trash_file")).toEqual([]);
  });

  it("leaves a file where it is when the provider cannot move it, and deletes it there in the end", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const id = await w.photo();
    const path = (await w.copies(id))[0]!.path;
    w.hook.before = (_h, method, key) => (method === "PUT" && key.includes("/.photos/trash/") ? new Response("<Error><Code>InvalidRequest</Code></Error>", { status: 400 }) : undefined);
    await erase(w, id);
    await w.settle();
    expect(w.on("a")).toContain(path);
    pass(8 * DAY);
    await w.settle();
    expect(w.on("a")).toEqual([]);
  });

  it("takes in the damaged copy a repair replaced, and the file a photo had before", async () => {
    const w = await placementWorld();
    const [, b] = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    const id = await w.photo();
    await w.settle();
    const bad = (await w.copies(id)).find((c) => c.connection_id === b.id)!;
    Object.assign(w.buckets.get("b.test")!.objects.get(bad.path)!, { body: new TextEncoder().encode("1 rebmun otohp"), etag: "changed" });
    await w.call("/storage/scrubs", "POST", {});
    await w.settle();
    expect(trash(w, "b").map((k) => text(w, "b", k))).toEqual(["1 rebmun otohp"]);
    expect((await w.vouched()).get(id)).toBe(2);
    const res = await w.photos(`/assets/${id}/original`, { method: "PUT", body: new TextEncoder().encode("a new file"), headers: { "content-type": "image/jpeg" } });
    expect(res.status).toBe(200);
    await w.settled();
    await w.settle();
    expect(trash(w, "a").map((k) => text(w, "a", k))).toEqual(["photo number 1"]);
    expect(trash(w, "b").map((k) => text(w, "b", k)).sort()).toEqual(["1 rebmun otohp", "photo number 1"]);
    expect((await w.vouched()).get(id)).toBe(2);
  });

  it("is worked on by two at once without a file getting lost", async () => {
    for (let late = 1; late <= 12; late++) {
      const w = await placementWorld();
      await w.bucket("a", "primary");
      const id = await w.photo();
      await w.settle();
      await erase(w, id);
      const [keeper] = [...w.keepers.all.values()];
      // The first stands still at one of its requests while the second does all of it.
      let n = 0;
      let second: Promise<unknown> | undefined;
      w.hook.before = async () => {
        if (++n !== late || second) return;
        second = keeper!.object.alarm!();
        await second;
      };
      await keeper!.object.alarm!();
      await second;
      w.hook.before = undefined;
      await w.settle();
      const rows = await w.rows<{ path: string; state: string }>("SELECT path, state FROM photos_trash_file");
      expect([late, rows, w.on("a")]).toEqual([late, [{ path: trash(w, "a")[0], state: "kept" }], trash(w, "a")]);
      expect(text(w, "a", trash(w, "a")[0]!)).toBe("photo number 1");
      restoreGlobals();
      if (n < late) break;
    }
  });

  it("is its owner's once the connection is removed", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    await w.bucket("b", "primary");
    await w.call(`/storage/connections/${a.id}/drain`, "POST");
    await w.settle();
    const b2 = (await data<StorageConnection[]>(await w.call("/storage/connections"))).find((c) => c.label === "b")!;
    const id = await w.photo();
    await w.patch(a, { state: "active", priority: 9 });
    await w.call(`/storage/connections/${b2.id}/drain`, "POST");
    await erase(w, id);
    await w.settle();
    expect(trash(w, "b")).toHaveLength(1);
    pass(2 * 60_000);
    // Its owner is told, and it is on record.
    expect(await data<unknown>(await w.call(`/storage/connections/${b2.id}`, "DELETE"))).toMatchObject({ id: b2.id, state: "removed", filesLeft: { files: 1 } });
    expect((await w.events()).find((e) => e.type === "storage.connection.removed")!.payload).toContain('"filesLeft":1');
    pass(20 * DAY);
    await w.settle();
    expect(trash(w, "b")).toHaveLength(1);
    expect(await w.rows("SELECT * FROM photos_trash_file")).toEqual([]);
  });

  it("of one workspace is not another's", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    await erase(w, await w.photo());
    await sweepTrash(w.env as never);
    const [row] = await w.rows<{ tenant_id: string }>("SELECT tenant_id FROM photos_trash_file");
    const [asset] = await w.rows<{ tenant_id: string }>("SELECT tenant_id FROM photos_change LIMIT 1");
    expect(row!.tenant_id).toBe(asset!.tenant_id);
  });
});

it("names a file in the trash so that people know it and no provider minds", () => {
  const id = "bin_01J00000000000000012345678";
  expect(trashKey("IMG_0001.JPG", id)).toBe(".photos/trash/IMG_0001-12345678.JPG");
  expect(trashKey("Été à la plage.heic", id)).toBe(".photos/trash/Été à la plage-12345678.heic");
  expect(trashKey('../..\\a:b*?"<>|.png', id)).toBe(".photos/trash/a_b_-12345678.png");
  expect(trashKey("..", id)).toBe(".photos/trash/file-12345678");
  expect(trashKey(`${"é".repeat(300)}.jpg`, id)).toBe(`.photos/trash/${"é".repeat(60)}-12345678.jpg`);
});

describe("a photo that somebody wants rid of", () => {
  const world = async () => {
    const w = await placementWorld();
    const cons = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    const [id, stays] = [await w.photo(), await w.photo()];
    await w.run();
    await w.settle();
    return { ...w, cons, id, stays };
  };
  type W = Awaited<ReturnType<typeof world>>;
  const act = <T>(w: W, body: Record<string, unknown>, path = "/assets:delete") => w.post<T>(path, body);
  const bin = (w: W, id: string) => w.post("/assets:trash", { assetIds: [id] });
  const put = (w: W, id: string, text: string, query = "", actor?: string) => w.photos(`/assets/${id}/original${query}`, { method: "PUT", body: new TextEncoder().encode(text), headers: { "content-type": "image/jpeg" }, ...(actor ? { actor } : {}) });
  /** Files that hold these words, wherever they are. */
  const holding = (w: W, words: string) => [...w.buckets.values()].flatMap((b) => [...b.objects].filter(([, o]) => new TextDecoder().decode(o.body) === words).map(([k]) => k));

  it("leaves no file on any storage once the keeper has looked, and none in the trash", async () => {
    const w = await world();
    await bin(w, w.id);
    expect(await act(w, { assetIds: [w.id], deleteFilesNow: true })).toEqual({ changed: [w.id], refused: [] });
    await w.settled();
    await w.settle();
    expect(holding(w, "photo number 1")).toEqual([]);
    for (const n of ["a", "b"]) expect(w.on(n).some((k) => k.includes(w.id) || k.includes("trash"))).toBe(false);
    expect(await w.rows("SELECT * FROM photos_trash_file")).toEqual([]);
    expect((await w.vouched()).get(w.stays)).toBe(2);
    // Emptying the photo trash takes the same wish.
    await bin(w, w.stays);
    expect(await act(w, { deleteFilesNow: true }, "/trash:empty")).toEqual({ changed: 1, more: false });
    await w.settled();
    await w.settle();
    expect([...w.on("a"), ...w.on("b")]).toEqual([]);
  });

  it("is asked for: without it, or with anything but yes, the days stand", async () => {
    const w = await world();
    await bin(w, w.id);
    for (const deleteFilesNow of ["true", 1, null]) {
      expect(await errorCode(await w.photos("/assets:delete", { method: "POST", body: JSON.stringify({ assetIds: [w.id], deleteFilesNow }) }))).toEqual([400, "validation_failed"]);
      expect(await errorCode(await w.photos("/trash:empty", { method: "POST", body: JSON.stringify({ deleteFilesNow }) }))).toEqual([400, "validation_failed"]);
    }
    expect(await errorCode(await put(w, w.stays, "x", "?deleteFilesNow=yes"))).toEqual([400, "validation_failed"]);
    await act(w, { assetIds: [w.id], deleteFilesNow: false });
    await w.settled();
    await w.settle();
    expect(holding(w, "photo number 1")).toHaveLength(2);
  });

  it("whose file is replaced: the old one goes, the new one and the photo stay", async () => {
    const w = await world();
    expect((await put(w, w.id, "without the address", "?deleteFilesNow=true")).status).toBe(200);
    await w.settled();
    await w.settle();
    expect(holding(w, "photo number 1")).toEqual([]);
    expect(holding(w, "without the address")).toHaveLength(2);
    expect((await put(w, w.stays, "a better one")).status).toBe(200);
    await w.settled();
    await w.settle();
    expect(holding(w, "photo number 2")).toHaveLength(2);
  });

  it("goes from a storage that did not answer when that does, and also where it was thought to be missing", async () => {
    const w = await world();
    w.buckets.get("b.test")!.down = true;
    const onA = (await w.copies(w.id)).find((c) => c.connection_id === w.cons[0]!.id)!;
    await w.rows("UPDATE photos_replica SET state = 'missing' WHERE id = ? RETURNING id", onA.id);
    await bin(w, w.id);
    await act(w, { assetIds: [w.id], deleteFilesNow: true });
    await w.settled();
    await w.settle();
    expect(holding(w, "photo number 1")).toHaveLength(1);
    w.buckets.get("b.test")!.down = false;
    await w.settleFor(4);
    expect(holding(w, "photo number 1")).toEqual([]);
    expect(await w.rows("SELECT * FROM photos_trash_file")).toEqual([]);
  });

  it("stays where its provider has it locked, which the answer says, and goes on the day it may", async () => {
    const w = await world();
    const until = Date.now() + 20 * DAY;
    const lock = (id: string) => w.rows("UPDATE photos_replica SET locked_until = ? WHERE asset_id = ? AND connection_id = ? RETURNING id", until, id, w.cons[1]!.id);
    await lock(w.id);
    await lock(w.stays);
    await bin(w, w.id);
    expect(await act(w, { assetIds: [w.id], deleteFilesNow: true })).toEqual({ changed: [w.id], refused: [], filesLocked: { files: 1, until: new Date(until).toISOString() } });
    expect(((await (await put(w, w.stays, "another", "?deleteFilesNow=true")).json()) as { data: unknown }).data).toMatchObject({ filesLocked: { files: 1, until: new Date(until).toISOString() } });
    await w.settled();
    await w.settle();
    expect([holding(w, "photo number 1").length, holding(w, "photo number 2").length]).toEqual([1, 1]);
    pass(21 * DAY);
    await w.settle();
    expect([holding(w, "photo number 1").length, holding(w, "photo number 2").length]).toEqual([0, 0]);
  });

  it("cannot be got rid of by someone who may not delete it, and nobody's other files go with it", async () => {
    const w = await world();
    await w.share("usr_admin");
    await erase(w, w.stays);
    await w.settle();
    await bin(w, w.id);
    // An editor of the library: may put it in the trash, not delete another person's photo for good.
    expect(await w.post("/assets:delete", { assetIds: [w.id], deleteFilesNow: true }, "usr_admin")).toEqual({ changed: [], refused: [w.id] });
    expect(await w.post("/trash:empty", { deleteFilesNow: true }, "usr_admin")).toEqual({ changed: 0, more: false });
    await w.post("/assets:restore", { assetIds: [w.id] });
    expect((await put(w, w.id, "mine now", "?deleteFilesNow=true", "usr_admin")).status).toBe(403);
    await w.settle();
    expect(holding(w, "photo number 1")).toHaveLength(2);
    await bin(w, w.id);
    await act(w, { assetIds: [w.id], deleteFilesNow: true });
    await w.settled();
    await w.settle();
    // What was deleted before without that wish keeps its days.
    expect([holding(w, "photo number 1").length, holding(w, "photo number 2").length]).toEqual([0, 2]);
  });
});

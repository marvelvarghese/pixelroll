import type { PhotoAsset, PhotoAssetDetail, TimelineBucket } from "@saas/contracts/photos";
import { sweepImports } from "@photos-worker/imports/engine";
import { sweepTrash } from "@photos-worker/trash";
import { errorCode, pass, restoreGlobals } from "./hub-world";
import { importsWorld, liveClip, liveStill, shot, type ImportsWorld } from "./imports-world";

afterEach(restoreGlobals);
const DAY = 86_400_000;

/** A folder of photos on one bucket, taken in. */
async function adopted(over: { backup?: boolean } = {}) {
  const w = await importsWorld();
  const a = await w.bucket("a", "primary");
  const b = over.backup ? await w.bucket("b", "backup") : null;
  w.put("a", "Trips/Nepal/IMG_1.jpg", shot(1, "2019:03:02 08:00:00"));
  w.put("a", "Trips/Nepal/IMG_2.jpg", shot(2, "2021:07:09 08:00:00"));
  const before = w.theirs("a");
  const done = await w.bring(a.id, "Trips");
  const ids = (await w.items(done.id)).map((i) => i.assetId!);
  return { ...w, a, b, before, done, ids };
}
const trash = (w: ImportsWorld, assetIds: string[]) => w.post("/assets:trash", { assetIds });

describe("a folder taken in where it is", () => {
  it("shows its photos in the timeline, each by its own date, and leaves the files as they were", async () => {
    const w = await adopted();
    expect(w.done).toMatchObject({ state: "done", kind: "folder", phase: null, problem: null, source: { folder: "Trips" }, counts: { found: 2, added: 2, waiting: 0, duplicate: 0, skipped: 0, failed: 0 } });
    expect(await w.json<TimelineBucket[]>(`/libraries/${w.libraryId}/buckets`)).toEqual([{ bucket: "2021-07", count: 1 }, { bucket: "2019-03", count: 1 }]);
    const one = await w.json<PhotoAssetDetail>(`/assets/${w.ids[0]}`);
    expect(one).toMatchObject({ originalName: "IMG_1.jpg", takenAt: "2019-03-02T08:00:00.000Z", thumbnail: "ready", copies: { verified: 1, wanted: 1 }, details: { folder: "Trips/Nepal" } });
    expect(Buffer.from(await (await w.photos(`/assets/${w.ids[0]}/original`)).arrayBuffer()).toString("base64")).toBe(w.before.get("pix/Trips/Nepal/IMG_1.jpg"));
    // Nothing was copied, moved or renamed: only thumbnails were added.
    expect(w.theirs("a")).toEqual(w.before);
    expect(w.originals("a").filter((k) => k.includes("ast_"))).toEqual([]);
    expect(await w.copies(w.ids[0]!)).toMatchObject([{ path: "pix/Trips/Nepal/IMG_1.jpg", state: "ok" }]);
    expect((await w.events()).filter((e) => e.type === "photos.import.completed").map((e) => JSON.parse(e.payload))).toEqual([{ importId: w.done.id, libraryId: w.libraryId, kind: "folder", added: 2, duplicate: 0, skipped: 0, failed: 0 }]);
  });

  it("gives each photo the copies its policy wants, and counts the person's own file as one", async () => {
    const w = await adopted({ backup: true });
    await w.settle();
    for (const id of w.ids) expect((await w.json<PhotoAsset>(`/assets/${id}`)).copies).toEqual({ verified: 2, wanted: 2 });
    expect(w.originals("b")).toHaveLength(2);
    expect(w.theirs("a")).toEqual(w.before);
    expect([...(await w.vouched()).values()]).toEqual([2, 2]);
    expect((await w.waiting())).toEqual([]);
  });

  it("takes in only photos and videos, says why it left others out, and never what PixelRoll keeps", async () => {
    const w = await importsWorld();
    const a = await w.bucket("a", "primary");
    const mine = await w.add(shot("mine"), "image/jpeg");
    await w.run();
    w.put("a", "x/good.jpg", shot(1));
    w.put("a", "x/again/good copy.jpg", shot(1));
    w.put("a", "x/mine.jpg", shot("mine"));
    w.put("a", "x/empty.jpg", new Uint8Array());
    w.put("a", "x/notes.txt", new Uint8Array(5));
    const done = await w.bring(a.id);
    expect(done.counts).toEqual({ found: 4, waiting: 0, added: 1, duplicate: 2, skipped: 1, failed: 0, undone: 0, otherFiles: 1 });
    const byName = Object.fromEntries((await w.items(done.id)).map((i) => [i.name, i]));
    expect(byName["x/mine.jpg"]).toMatchObject({ state: "duplicate", reason: "in_library", assetId: mine });
    expect(byName["x/empty.jpg"]).toMatchObject({ state: "skipped", reason: "empty", assetId: null });
    expect((await w.items(done.id, "?state=skipped")).map((i) => i.name)).toEqual(["x/empty.jpg"]);
  });

  it("run again adds nothing, and a photo in the trash stays there", async () => {
    const w = await adopted();
    await trash(w, [w.ids[0]!]);
    w.put("a", "Trips/IMG_3.jpg", shot(3));
    pass(DAY);
    const again = await w.bring(w.a.id, "Trips");
    expect(again.counts).toMatchObject({ found: 3, added: 1, duplicate: 1, skipped: 1 });
    expect(await w.items(again.id, "?state=skipped")).toMatchObject([{ reason: "in_trash", assetId: w.ids[0] }]);
    expect(await w.rows("SELECT id FROM photos_asset")).toHaveLength(3);
  });

  it("takes in photos on storage that only reads, and keeps thumbnails where it may write", async () => {
    const w = await importsWorld();
    const a = await w.bucket("a", "primary");
    const ro = await w.bucket("ro", "spare");
    await w.control.prepare("UPDATE storage_connection SET mode = 'ro' WHERE id = ?").bind(ro.id).run();
    w.put("ro", "one.jpg", shot(1));
    const before = [...w.buckets.get("ro.test")!.objects.keys()];
    const done = await w.bring(ro.id);
    const [item] = await w.items(done.id);
    expect(await w.json<PhotoAsset>(`/assets/${item!.assetId}`)).toMatchObject({ thumbnail: "ready" });
    expect([...w.buckets.get("ro.test")!.objects.keys()]).toEqual(before);
    await w.settle();
    // Its rule wants the copy on the primary, where it is now; the thumbnail is still there.
    expect((await w.copies(item!.assetId!)).map((c) => c.connection_id)).toContain(a.id);
    expect((await w.photos(`/assets/${item!.assetId}/thumbnail`)).status).toBe(200);
    expect([...w.buckets.get("ro.test")!.objects.keys()]).toEqual(before);
  });

  it("puts an iPhone's still and its video together, as an upload does", async () => {
    const w = await importsWorld();
    const a = await w.bucket("a", "primary");
    w.put("a", "IMG_7.JPG", liveStill("ABC-7"));
    w.put("a", "IMG_7.MOV", liveClip("ABC-7"));
    const done = await w.bring(a.id);
    const [still, clip] = await w.items(done.id);
    expect(await w.json<PhotoAsset>(`/assets/${still!.assetId}`)).toMatchObject({ kind: "live", motion: true });
    expect(await w.json<PhotoAsset>(`/assets/${clip!.assetId}`)).toMatchObject({ visibility: "hidden" });
  });
});

describe("the person's own file", () => {
  it("stays when its photo is deleted for good, by hand or by the calendar, while what PixelRoll made goes", async () => {
    const w = await adopted({ backup: true });
    await w.settle();
    await trash(w, w.ids);
    expect(await w.post("/assets:delete", { assetIds: [w.ids[0]] })).toMatchObject({ changed: [w.ids[0]], filesLeft: 1 });
    await w.settled();
    pass(31 * DAY);
    expect((await sweepTrash(w.env as never)).photos).toBe(1);
    // Not even on its way to the trash there: only the backup's copies are.
    expect((await w.rows<{ connection_id: string }>("SELECT DISTINCT connection_id FROM photos_trash_file")).map((r) => r.connection_id)).toEqual([w.b!.id]);
    await w.settleFor(24 * 8);
    expect(await w.rows("SELECT id FROM photos_asset")).toEqual([]);
    expect(w.theirs("a")).toEqual(w.before);
    expect(w.on("a").filter((k) => !w.before.has(k))).toEqual([]);
    expect(w.on("b")).toEqual([]);
    // It can be taken in again.
    expect((await w.bring(w.a.id, "Trips")).counts).toMatchObject({ added: 2 });
  });

  it("stays when another file takes its photo's place", async () => {
    const w = await adopted();
    const res = await w.photos(`/assets/${w.ids[0]}/original`, { method: "PUT", headers: { "content-type": "image/jpeg" }, body: shot("edited") as never });
    expect(((await res.json()) as { data: unknown }).data).toMatchObject({ filesLeft: 1 });
    await w.settled();
    expect(await w.rows("SELECT id FROM photos_trash_file")).toEqual([]);
    await w.run();
    await w.settleFor(24 * 8);
    expect(w.theirs("a")).toEqual(w.before);
    expect((await w.copies(w.ids[0]!)).map((c) => c.path)).toEqual([expect.stringContaining("ast_")]);
  });

  it("stays when its connection is emptied and removed, after every photo has a copy elsewhere", async () => {
    const w = await adopted();
    const c = await w.bucket("c", "primary");
    await w.settle();
    expect((await w.call(`/storage/connections/${w.a.id}/drain`, "POST", {})).status).toBeLessThan(300);
    await w.settleFor(30);
    for (const id of w.ids) expect((await w.copies(id)).map((x) => x.connection_id)).toEqual([c.id]);
    expect([...(await w.vouched()).values()].every((n) => n > 0)).toBe(true);
    expect(w.theirs("a")).toEqual(w.before);
    expect((await w.call(`/storage/connections/${w.a.id}`, "DELETE")).status).toBeLessThan(300);
    expect(w.theirs("a")).toEqual(w.before);
  });

  it("is not moved to make room or for the sake of order", async () => {
    const w = await adopted();
    await w.bucket("c", "primary");
    await w.settle();
    expect((await w.call("/storage/rebalances", "POST", {})).status).toBe(202);
    await w.settleFor(3);
    expect(w.theirs("a")).toEqual(w.before);
    for (const id of w.ids) expect((await w.copies(id)).map((x) => x.connection_id)).toEqual([w.a.id]);
  });

  it("stays as its owner edited it, while the photo is kept as it was", async () => {
    const w = await adopted({ backup: true });
    await w.settle();
    w.put("a", "Trips/Nepal/IMG_1.jpg", shot("edited in Drive"));
    const edited = w.theirs("a");
    expect((await w.call("/storage/scrubs", "POST", {})).status).toBeLessThan(300);
    await w.settle();
    expect(await w.rows("SELECT id FROM photos_trash_file")).toEqual([]);
    await w.settleFor(24 * 8);
    // The photo has two good copies again, one of them ours, and the edited file was not touched.
    expect([...(await w.vouched()).values()]).toEqual([2, 2]);
    expect(w.theirs("a")).toEqual(edited);
    expect((await w.photos(`/assets/${w.ids[0]}/original`)).status).toBe(200);
  });

  it("is refused by the hub's own delete and overwrite", async () => {
    const w = await adopted();
    const at = `/v1/internal/tenants/${w.tenantId}/connections/${w.a.id}/objects`;
    const path = encodeURIComponent("pix/Trips/Nepal/IMG_1.jpg");
    expect(await errorCode(await w.internal(`${at}?path=${path}&size=1`, { method: "DELETE" }))).toEqual([409, "adopted_file"]);
    expect(await errorCode(await w.internal(`${at}?key=x.jpg&path=${path}`, { method: "PUT", body: "x" }))).toEqual([409, "adopted_file"]);
    expect(w.theirs("a")).toEqual(w.before);
  });

  it("moves when its owner asks for that, and is theirs in the new place too", async () => {
    const w = await adopted();
    const c = await w.bucket("c", "backup");
    await w.control.prepare("UPDATE storage_connection SET role = 'spare' WHERE id = ?").bind(c.id).run();
    const res = await w.call("/storage/transfers", "POST", { kind: "move", fromConnectionId: w.a.id, toConnectionId: c.id, files: [{ ref: "pix/Trips/Nepal/IMG_1.jpg" }] });
    expect(res.status).toBeLessThan(300);
    await w.transfers.ring();
    const [copy] = await w.copies(w.ids[0]!);
    expect(copy!.connection_id).toBe(c.id);
    const there = w.theirs("c");
    expect(there.size).toBe(1);
    await trash(w, w.ids);
    await w.post("/assets:delete", { assetIds: w.ids });
    await w.settled();
    await w.settleFor(24 * 8);
    expect(w.theirs("c")).toEqual(there);
  });

  it("takes none of the room its owner gives PixelRoll", async () => {
    const w = await adopted();
    await w.settleFor(24 * 8);
    const used = (await w.connection(w.a.id)).usedBytes;
    const made = w.on("a").filter((k) => k.includes(".photos/")).reduce((n, k) => n + w.buckets.get("a.test")!.objects.get(k)!.body.byteLength, 0);
    expect(used).toBe(made);
  });
});

describe("undoing", () => {
  it("puts what the import added in the trash and nothing else, and leaves every file as it was", async () => {
    const w = await adopted();
    const own = await w.add(shot("own"), "image/jpeg");
    expect((await w.act(w.done.id, "undo")).status).toBe(200);
    await w.work();
    expect(await w.look(w.done.id)).toMatchObject({ state: "undone", counts: { added: 0, undone: 2 } });
    expect((await w.json<PhotoAsset[]>("/trash")).map((a) => a.id).sort()).toEqual([...w.ids].sort());
    expect((await w.json<PhotoAsset>(`/assets/${own}`)).trashedAt).toBeNull();
    pass(31 * DAY);
    await sweepTrash(w.env as never);
    await w.settleFor(24 * 8);
    expect([...w.theirs("a")].filter(([k]) => k.includes("Trips"))).toEqual([...w.before]);
    expect(await errorCode(await w.act(w.done.id, "undo"))).toEqual([409, "conflict"]);
  });
});

describe("who may, and how much", () => {
  it("is for owners and admins of the workspace who may add to the library, and its starter's alone", async () => {
    const w = await importsWorld();
    const a = await w.bucket("a", "primary");
    w.put("a", "1.jpg", shot(1));
    await w.share("usr_viewer", "editor");
    expect(await errorCode(await w.begin(a.id, "", { actor: "usr_viewer" }))).toEqual([403, "forbidden"]);
    expect(await errorCode(await w.begin(a.id, "", { actor: "usr_admin" }))).toEqual([404, "not_found"]);
    expect(await errorCode(await w.begin("con_00000000000000000000000000"))).toEqual([404, "not_found"]);
    expect(await errorCode(await w.begin(a.id, "../x"))).toEqual([400, "validation_failed"]);
    expect(await errorCode(await w.begin(a.id, ".photos"))).toEqual([400, "validation_failed"]);
    const { id } = await w.bring(a.id);
    for (const path of [`/imports/${id}`, `/imports/${id}/items`]) expect(await errorCode(await w.photos(path, { actor: "usr_admin" }))).toEqual([404, "not_found"]);
    expect(await w.json("/imports", { actor: "usr_admin" })).toEqual([]);
  });

  it("stops at the next step when its starter may no longer add, or browse", async () => {
    const w = await importsWorld();
    const a = await w.bucket("a", "primary");
    w.put("a", "1.jpg", shot(1));
    await w.share("usr_admin");
    const start = async () => ((await (await w.begin(a.id, "", { actor: "usr_admin" })).json()) as { data: { id: string } }).data.id;
    const one = await start();
    await w.share("usr_admin", "viewer");
    await w.work();
    expect(await w.json(`/imports/${one}`, { actor: "usr_admin" })).toMatchObject({ state: "failed", problem: "library_forbidden", counts: { added: 0 } });
    expect(await w.rows("SELECT id FROM photos_asset")).toEqual([]);
  });

  it("does not say whose a file is that is a photo in another library", async () => {
    const w = await adopted();
    const other = (await w.json<{ libraries: { id: string }[] }>("/tenants/current", { actor: "usr_admin" })).libraries[0]!.id;
    const id = ((await (await w.begin(w.a.id, "Trips", { actor: "usr_admin", library: other })).json()) as { data: { id: string } }).data.id;
    await w.work();
    const items = await w.json<{ state: string; reason: string; assetId: string | null }[]>(`/imports/${id}/items`, { actor: "usr_admin" });
    expect(items.map((i) => [i.state, i.reason, i.assetId])).toEqual([["skipped", "in_use", null], ["skipped", "in_use", null]]);
  });

  it("starts one import of a folder, not two, and needs storage it may write to", async () => {
    const w = await importsWorld();
    const a = await w.bucket("a", "primary");
    expect((await w.begin(a.id, "x")).status).toBe(201);
    expect(await errorCode(await w.begin(a.id, "x"))).toEqual([409, "conflict"]);
    expect((await w.begin(a.id, "y")).status).toBe(201);
    expect((await w.begin(a.id, "z")).status).toBe(201);
    expect(await errorCode(await w.begin(a.id, "q"))).toEqual([409, "limit_reached"]);
    await w.control.prepare("UPDATE storage_connection SET mode = 'ro'").run();
    expect(await errorCode(await w.begin(a.id, "w"))).toEqual([409, "no_writable_storage"]);
  });
});

describe("an import that is stopped", () => {
  const many = async (n: number) => {
    const w = await importsWorld();
    const a = await w.bucket("a", "primary");
    for (let i = 0; i < n; i++) w.put("a", `many/${String(i).padStart(4, "0")}.jpg`, shot(i));
    return { ...w, a, before: w.theirs("a") };
  };

  it("goes on where it was after it was cancelled", async () => {
    const w = await many(90);
    const { id } = ((await (await w.begin(w.a.id)).json()) as { data: { id: string } }).data;
    let puts = 0;
    let cancelled: Promise<Response> | null = null;
    w.hook.before = (_h, m, k) => void (m === "GET" && k.includes("many/") && ++puts === 50 && (cancelled = w.act(id, "cancel")));
    await w.work();
    expect((await cancelled!)!.status).toBe(200);
    w.hook.before = undefined;
    const half = await w.look(id);
    expect(half.state).toBe("cancelled");
    expect(half.counts.waiting).toBeGreaterThan(0);
    expect(half.counts.added).toBeGreaterThan(0);
    expect((await w.act(id, "resume")).status).toBe(200);
    expect(await w.work()).toEqual([]);
    expect(await w.look(id)).toMatchObject({ state: "done", counts: { found: 90, added: 90, duplicate: 0, waiting: 0 } });
    expect(await w.rows("SELECT id FROM photos_asset")).toHaveLength(90);
    expect(w.theirs("a")).toEqual(w.before);
  }, 60_000);

  it("waits for storage that does not answer, and gives up on one file that cannot be read without stopping the rest", async () => {
    const w = await many(6);
    w.hook.before = (_h, m, k) => (m === "GET" && k.includes("0003.jpg") ? new Response(null, { status: 500 }) : undefined);
    const { id } = ((await (await w.begin(w.a.id)).json()) as { data: { id: string } }).data;
    expect(await w.work()).toEqual([]);
    expect(await w.look(id)).toMatchObject({ state: "done", counts: { added: 5, failed: 1 } });
    expect(await w.items(id, "?state=failed")).toMatchObject([{ name: "many/0003.jpg", reason: "storage_unavailable" }]);
    w.hook.before = undefined;
    expect((await w.act(id, "resume")).status).toBe(200);
    await w.work();
    expect(await w.look(id)).toMatchObject({ state: "done", counts: { added: 6, failed: 0 } });
  });

  it("is taken up again when its Workflow was lost", async () => {
    const w = await many(3);
    const { id } = ((await (await w.begin(w.a.id)).json()) as { data: { id: string } }).data;
    w.started.length = 0;
    expect(await sweepImports(w.env as never)).toBe(0);
    pass(4 * 3_600_000);
    expect(await sweepImports(w.env as never)).toBe(1);
    await w.work();
    expect(await w.look(id)).toMatchObject({ state: "done", counts: { added: 3 } });
  });
});

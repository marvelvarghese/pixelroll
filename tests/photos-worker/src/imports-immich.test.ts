import type { ImmichCheck, ImportSourceManifest } from "@saas/contracts/photos-imports";
import type { PhotoAlbum, PhotoAsset, PhotoAssetDetail, PhotoTag } from "@saas/contracts/photos";
import { sweepImports } from "@photos-worker/imports/engine";
import { errorCode, pass, restoreGlobals } from "./hub-world";
import { immichWorld, KEY, OTHER, uuid, type ImmichWorld } from "./immich-source";
import { liveClip, liveStill, shot } from "./imports-world";
import { movie } from "../../media/src/build";

afterEach(restoreGlobals);
const DAY = 86_400_000;

async function world(over: { backup?: boolean } = {}) {
  const w = await immichWorld();
  await w.bucket("a", "primary");
  if (over.backup) await w.bucket("b", "backup");
  return w;
}
/** A photo by its name. */
const named = async (w: ImmichWorld, name: string) => {
  const [r] = await w.rows<{ id: string }>("SELECT id FROM photos_asset WHERE original_name = ?", name);
  return r ? w.json<PhotoAssetDetail>(`/assets/${r.id}`) : null;
};
const albums = (w: ImmichWorld) => w.json<PhotoAlbum[]>("/albums");
const inAlbum = async (w: ImmichWorld, id: string) => (await w.json<PhotoAsset[]>(`/albums/${id}/assets`)).map((a) => a.originalName).sort();
const outcome = async (w: ImmichWorld, id: string) => Object.fromEntries((await w.items(id)).map((i) => [i.name, i.reason ?? i.state]));

describe("an Immich server's photos", () => {
  it("come in with their albums, favourites, archive, tags and people, on as much storage as the policy wants", async () => {
    const w = await world({ backup: true });
    w.server.add({ n: 11, name: "a.jpg", body: shot(1), favourite: true }, { n: 12, name: "b.jpg", body: shot(2), visibility: "archive" }, { n: 13, name: "c.jpg", body: shot(3) });
    w.server.albums.push({ n: 21, name: "Nepal", description: "A trip", of: [11, 12] }, { n: 22, name: "Empty", of: [] });
    w.server.tags.push({ n: 31, value: "Places/Nepal", of: [11] });
    w.server.people.push({ n: 41, name: "Bo", of: [13] }, { n: 42, name: "", of: [11] }, { n: 43, name: "Nobody", hidden: true, of: [11] });
    const done = await w.imported();
    expect(done).toMatchObject({ kind: "immich", state: "done", phase: null, problem: null, source: { url: "https://immich.test", sharedAlbums: false }, counts: { found: 3, added: 3, waiting: 0, skipped: 0, failed: 0 } });
    const [a, b, c] = [await named(w, "a.jpg"), await named(w, "b.jpg"), await named(w, "c.jpg")];
    expect([a!.favourite, b!.favourite, a!.visibility, b!.visibility]).toEqual([true, false, "timeline", "archive"]);
    const all = await albums(w);
    expect(all.map((x) => [x.name, x.description, x.assetCount]).sort()).toEqual([["Empty", "", 0], ["Nepal", "A trip", 2]]);
    expect(await inAlbum(w, all.find((x) => x.name === "Nepal")!.id)).toEqual(["a.jpg", "b.jpg"]);
    expect((await w.json<PhotoTag[]>("/tags")).map((t) => t.name)).toEqual(["People/Bo", "Places/Nepal"]);
    expect(await w.rows("SELECT a.original_name AS n FROM photos_asset_tag x JOIN photos_asset a ON a.id = x.asset_id JOIN photos_tag t ON t.id = x.tag_id WHERE t.name = 'People/Bo'")).toEqual([{ n: "c.jpg" }]);
    await w.settle();
    expect([...(await w.vouched()).values()]).toEqual([2, 2, 2]);
    expect(c!.thumbnail).toBe("ready");
    expect((await w.events()).filter((e) => e.type === "photos.import.completed").map((e) => JSON.parse(e.payload))).toMatchObject([{ kind: "immich", added: 3 }]);
  });

  it("keep what was said about them over there, and what the file says where nobody changed it", async () => {
    const w = await world();
    const file = "2019-03-02T08:00:00.000Z";
    w.server.add(
      { n: 11, name: "same.jpg", body: shot(1), taken: file },
      { n: 12, name: "moved.jpg", body: shot(2), taken: "2018-01-01T21:34:05.000Z", local: "2018-01-02T03:19:05.000Z", zone: "Asia/Kathmandu", place: [27.7, 85.3], description: "By hand", rating: 4 },
    );
    await w.imported();
    expect(await w.rows("SELECT a.original_name AS n, e.edits FROM photos_asset_edit e JOIN photos_asset a ON a.id = e.asset_id")).toEqual([
      { n: "moved.jpg", edits: JSON.stringify({ takenAt: Date.UTC(2018, 0, 1, 21, 34, 5), tz: "+05:45", place: { lat: 27.7, lon: 85.3 }, description: "By hand", rating: 4 }) },
    ]);
    const moved = (await named(w, "moved.jpg"))!;
    const said = { takenAt: "2018-01-01T21:34:05.000Z", details: { description: "By hand", rating: 4 } };
    expect(moved).toMatchObject(said);
    expect((await named(w, "same.jpg"))!.takenAt).toBe(file);
    // Read again, the file does not undo it.
    await w.rows("UPDATE photos_asset SET pipeline_state = 'failed' WHERE id = ?", moved.id);
    await w.rows("INSERT INTO photos_job (asset_id, tenant_id, kind, library_id, state, updated_at) SELECT id, tenant_id, 'pipeline', library_id, 'failed', 0 FROM photos_asset WHERE id = ?", moved.id);
    await w.post("/jobs:retry", { assetIds: [moved.id] });
    expect(await w.run()).toEqual([]);
    expect(await named(w, "moved.jpg")).toMatchObject({ ...said, thumbnail: "ready" });
  });

  it("run again add nothing, fill the same album, and bring what is new", async () => {
    const w = await world();
    w.server.add({ n: 11, name: "a.jpg", body: shot(1) }, { n: 12, name: "b.jpg", body: shot(2) });
    w.server.albums.push({ n: 21, name: "Nepal", of: [11] });
    await w.imported();
    const [before] = await albums(w);
    w.server.albums[0]!.of.push(12, 13);
    w.server.add({ n: 13, name: "c.jpg", body: shot(3) });
    w.server.assets.get(uuid(11))!.favourite = true;
    const fetched = w.server.calls.filter((c) => c.path.endsWith("/original")).length;
    const again = await w.imported();
    expect(again.counts).toMatchObject({ found: 3, added: 1, duplicate: 2 });
    // What is here already is known by its hash and not fetched.
    expect(w.server.calls.filter((c) => c.path.endsWith("/original")).length - fetched).toBe(1);
    expect((await albums(w)).map((a) => [a.id, a.assetCount])).toEqual([[before!.id, 3]]);
    expect((await named(w, "a.jpg"))!.favourite).toBe(true);
    expect(await w.rows("SELECT id FROM photos_asset")).toHaveLength(3);
  });

  it("other people's stay out unless asked for, and nobody's locked or trashed photo comes along", async () => {
    const w = await world();
    w.server.add(
      { n: 11, name: "mine.jpg", body: shot(1) }, { n: 12, name: "theirs.jpg", body: shot(2), owner: OTHER, favourite: true, visibility: "archive" }, { n: 13, name: "locked.jpg", body: shot(3), visibility: "locked" },
      { n: 14, name: "trashed.jpg", body: shot(4), trashed: true }, { n: 15, name: "also theirs.jpg", body: shot(5), owner: OTHER },
    );
    w.server.albums.push({ n: 21, name: "Ours", of: [11, 12, 13, 14] }, { n: 22, name: "Theirs", owner: OTHER, of: [15] });
    const done = await w.imported();
    expect(await outcome(w, done.id)).toEqual({ "mine.jpg": "added", "theirs.jpg": "not_yours" });
    expect((await albums(w)).map((a) => [a.name, a.assetCount])).toEqual([["Ours", 1]]);
    const all = await w.imported({ sharedAlbums: true });
    expect(await outcome(w, all.id)).toEqual({ "mine.jpg": "in_library", "theirs.jpg": "added", "also theirs.jpg": "added" });
    expect((await albums(w)).map((a) => [a.name, a.assetCount]).sort()).toEqual([["Ours", 2], ["Theirs", 1]]);
    // Its owner's favourite and archive are not this person's.
    expect(await named(w, "theirs.jpg")).toMatchObject({ favourite: false, visibility: "timeline" });
  });

  it("a live photo comes as one, whatever its halves say of each other", async () => {
    const w = await world();
    const clip = movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1, 10) });
    w.server.add({ n: 11, name: "IMG_1.jpg", body: liveStill("X"), clip: 12, taken: "2023-05-01T10:00:00.000Z" }, { n: 12, name: "IMG_1.mov", body: liveClip("X"), visibility: "hidden" }, { n: 13, name: "IMG_2.jpg", body: shot(9), clip: 14, visibility: "archive" }, { n: 14, name: "IMG_2.mov", body: clip, visibility: "hidden" });
    // One whose video is gone is a photo all the same.
    w.server.add({ n: 15, name: "IMG_3.jpg", body: shot(10), clip: 99 });
    const done = await w.imported();
    expect(await outcome(w, done.id)).toEqual({ "IMG_1.jpg": "added", "IMG_1.mov": "added", "IMG_2.jpg": "added", "IMG_2.mov": "added", "IMG_3.jpg": "added" });
    expect(await w.rows("SELECT original_name AS n, kind, visibility AS v FROM photos_asset ORDER BY n")).toEqual([
      { n: "IMG_1.jpg", kind: "live", v: "timeline" }, { n: "IMG_1.mov", kind: "video", v: "hidden" }, { n: "IMG_2.jpg", kind: "live", v: "archive" }, { n: "IMG_2.mov", kind: "video", v: "hidden" }, { n: "IMG_3.jpg", kind: "image", v: "timeline" },
    ]);
    expect(await w.rows("SELECT asset_id FROM photos_asset_media WHERE motion_asset_id IS NOT NULL")).toHaveLength(2);
  });

  it("a large file comes in pieces, and is one photo", async () => {
    const w = await world();
    const body = new Uint8Array(60 * 1024 * 1024 + 11);
    body.set(movie({ brand: "isom", created: Date.UTC(2022, 1, 3) }));
    body[body.length - 1] = 7;
    w.server.add({ n: 11, name: "long.mp4", body, taken: "2020-02-02T00:00:00.000Z", description: "The match" });
    const done = await w.imported();
    expect(done.counts).toMatchObject({ found: 1, added: 1, waiting: 0 });
    expect(await named(w, "long.mp4")).toMatchObject({ sizeBytes: body.length, takenAt: "2020-02-02T00:00:00.000Z", details: { description: "The match" } });
    expect(w.server.calls.filter((c) => c.path.endsWith("/original")).every((c) => c.range !== null)).toBe(true);
    expect([...(await w.vouched()).keys()]).toHaveLength(1);
    expect(w.originals("a")).toHaveLength(1);
  }, 60_000);

  it("says of each file why it was left out, and goes on without it", async () => {
    const w = await world();
    w.server.add({ n: 11, name: "good.jpg", body: shot(1) }, { n: 12, name: "notes.xyz", body: shot(2) }, { n: 13, name: "gone.jpg", body: shot(3) }, { n: 14, name: "other.jpg", body: shot(4) }, { n: 15, name: "empty.jpg", body: new Uint8Array() });
    w.server.hook.answer = (path) => (path.includes(uuid(13)) ? new Response(null, { status: 404 }) : path.includes(`${uuid(14)}/original`) ? new Response(shot(5) as BodyInit) : undefined);
    const done = await w.imported();
    expect(done.state).toBe("done");
    expect(await outcome(w, done.id)).toEqual({ "good.jpg": "added", "notes.xyz": "unsupported_type", "gone.jpg": "source_gone", "other.jpg": "source_changed", "empty.jpg": "empty" });
    // Tried again, what failed for a passing reason comes in.
    delete w.server.hook.answer;
    expect((await w.resume(done.id, KEY)).status).toBe(200);
    expect([...(await w.work()), ...(await w.run())]).toEqual([]);
    expect(await outcome(w, done.id)).toMatchObject({ "other.jpg": "added" });
  });

  it("one the server says nonsense about does not keep the others from coming", async () => {
    const w = await world();
    w.server.add({ n: 11, name: "a.jpg", body: shot(1) }, { n: 12, name: "b.jpg", body: shot(2) }, { n: 13, name: "c.jpg", body: shot(3) }, { n: 14, name: "d.jpg", body: shot(4) });
    w.server.edit.asset = (a) => {
      if (a.id === uuid(11)) return { ...a, originalFileName: undefined };
      if (a.id === uuid(12)) return null;
      if (a.id === uuid(13)) return { ...a, exifInfo: { fileSizeInByte: "many", dateTimeOriginal: 5, description: {}, latitude: "north", rating: [] }, livePhotoVideoId: 7, originalMimeType: 1 };
      return a;
    };
    const done = await w.imported();
    expect(done).toMatchObject({ state: "done", counts: { found: 3, added: 2, skipped: 1, otherFiles: 1 } });
    expect(await outcome(w, done.id)).toEqual({ [uuid(11)]: "damaged", "c.jpg": "added", "d.jpg": "added" });
  });

  it("undone, they are in the trash, and nothing over there was ever changed", async () => {
    const w = await world();
    w.server.add({ n: 11, name: "a.jpg", body: shot(1) });
    w.server.albums.push({ n: 21, name: "Nepal", of: [11] });
    const done = await w.imported();
    expect((await w.act(done.id, "undo")).status).toBe(200);
    expect(await w.work()).toEqual([]);
    expect(await w.look(done.id)).toMatchObject({ state: "undone", counts: { undone: 1 } });
    expect((await named(w, "a.jpg"))!.trashedAt).not.toBeNull();
    expect(w.server.calls.filter((c) => c.method !== "GET" && c.path !== "/search/metadata")).toEqual([]);
  });
});

describe("the server and its key", () => {
  it("is described for the form, and checked before anything is imported", async () => {
    const w = await world();
    w.server.add({ n: 11, name: "a.jpg", body: shot(1) });
    expect((await w.json<ImportSourceManifest[]>("/imports/sources")).map((s) => [s.kind, s.fields.map((f) => [f.key, f.secret])])).toEqual([["folder", []], ["immich", [["url", false], ["apiKey", true]]], ["takeout", []], ["picker", []]]);
    const check = (body: Record<string, unknown>, actor?: string) => w.photos(`/libraries/${w.libraryId}/imports:check`, { method: "POST", body: JSON.stringify({ kind: "immich", url: "https://immich.test/", apiKey: KEY, ...body }), ...(actor ? { actor } : {}) });
    w.server.state.permissions = ["asset.read", "asset.download", "album.read", "user.read", "asset.statistics"];
    expect(((await (await check({ url: "https://immich.test/api" })).json()) as { data: ImmichCheck }).data).toEqual({ version: "4.0.1", user: "Ann", photos: 1, videos: 0, albums: 0, missing: ["tag.read", "person.read"] });
    w.server.state.permissions = ["asset.read"];
    const lacks = await check({});
    expect([lacks.status, await lacks.clone().json()]).toMatchObject([422, { error: { code: "source_permissions", details: { missing: ["asset.download", "album.read", "user.read"] } } }]);
    expect(await errorCode(await check({ apiKey: "another-key-entirely" }))).toEqual([422, "source_refused"]);
    w.server.state.version = [1, 144, 1];
    expect(await errorCode(await check({}))).toEqual([422, "source_unsupported"]);
    w.server.state.down = true;
    expect(await errorCode(await check({}))).toEqual([422, "source_unavailable"]);
    expect(await errorCode(await check({}, "usr_viewer"))).toMatchObject([expect.any(Number), expect.stringMatching(/forbidden|not_found/)]);
    expect(await w.grants()).toEqual([]);
  });

  it("is never a private address, and a redirect is not followed", async () => {
    const w = await world();
    for (const url of ["http://immich.test", "https://127.0.0.1", "https://[::1]", "https://localhost", "https://nas.local", "https://u:p@immich.test", "https://2130706433", "https://immich.test?x=1", "ftp://immich.test", ""]) {
      expect([url, ...(await errorCode(await w.start({ url })))]).toEqual([url, 400, "validation_failed"]);
    }
    const said = (await (await w.start({ url: "https://127.0.0.1" })).json()) as { error: { message: string } };
    expect(said.error.message).toBe("The server's address must be a host name, not an IP address");
    expect(w.server.calls).toEqual([]);
    w.server.hook.answer = () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    expect(await errorCode(await w.start())).toEqual([422, "source_unsupported"]);
    expect(w.server.calls.map((c) => c.redirect)).toEqual(["manual"]);
  });

  it("keeps the key encrypted while it is needed, erases it afterwards, and shows it nowhere", async () => {
    const w = await world();
    w.server.add({ n: 11, name: "a.jpg", body: shot(1) });
    const { warn, error, log } = console;
    const said: unknown[] = [];
    console.warn = console.error = console.log = (...a: unknown[]) => void said.push(a);
    const res = await w.start();
    const seen = [await res.clone().text()];
    const { id } = ((await res.json()) as { data: { id: string } }).data;
    expect(await w.grants()).toMatchObject([{ status: "active" }]);
    seen.push(JSON.stringify(await w.grants()));
    expect([...(await w.work()), ...(await w.run())]).toEqual([]);
    expect(await w.grants()).toEqual([{ status: "revoked", envelope: "{}" }]);
    seen.push(JSON.stringify(await w.look(id)), JSON.stringify(await w.items(id)), JSON.stringify(await w.events()), JSON.stringify(said));
    for (const t of ["photos_import", "photos_import_item", "photos_import_set"]) seen.push(JSON.stringify(await w.rows(`SELECT * FROM ${t}`)));
    w.server.state.key = "changed-over-there";
    seen.push(await (await w.start()).text());
    for (const s of seen) expect(s).not.toContain(KEY);
    Object.assign(console, { warn, error, log });
    // Going on needs it again, and only the same person's will do.
    expect(await errorCode(await w.resume(id))).toEqual([409, "key_needed"]);
    w.server.state.key = KEY;
    w.server.hook.answer = (p) => (p === "/users/me" ? Response.json({ id: OTHER, name: "Bo" }) : undefined);
    expect(await errorCode(await w.resume(id, KEY))).toEqual([400, "validation_failed"]);
  });

  it("stops when the key is taken back, and goes on with a new one", async () => {
    const w = await world();
    for (let n = 11; n < 45; n++) w.server.add({ n, name: `${n}.jpg`, body: shot(n) });
    const { id } = ((await (await w.start()).json()) as { data: { id: string } }).data;
    let fetched = 0;
    w.server.hook.answer = (p) => {
      if (p.endsWith("/original") && ++fetched === 30) w.server.state.key = "a-new-key-over-there";
      return undefined;
    };
    expect(await w.work()).toEqual([]);
    expect(await w.look(id)).toMatchObject({ state: "failed", problem: "source_refused", counts: { failed: 0, skipped: 0 } });
    expect((await w.resume(id, "a-new-key-over-there")).status).toBe(200);
    expect((await w.grants()).map((g) => g.status)).toEqual(["revoked", "active"]);
    expect([...(await w.work()), ...(await w.run())]).toEqual([]);
    expect(await w.look(id)).toMatchObject({ state: "done", counts: { added: 34, waiting: 0, failed: 0 } });
    expect((await w.grants()).map((g) => g.status)).toEqual(["revoked", "revoked"]);
  });

  it("waits while the server is down without blaming any photo, and in the end says why it stopped", async () => {
    const w = await world();
    w.server.add({ n: 11, name: "a.jpg", body: shot(1) });
    const { id } = ((await (await w.start()).json()) as { data: { id: string } }).data;
    w.server.state.down = true;
    expect(await w.work()).toEqual([]);
    expect(await w.look(id)).toMatchObject({ state: "failed", problem: "source_unavailable", counts: { failed: 0 } });
    expect(w.slept.reduce((a, b) => a + b, 0)).toBeGreaterThan(DAY);
    w.server.state.down = false;
    // The key is still there for a month.
    expect((await w.resume(id)).status).toBe(200);
    expect([...(await w.work()), ...(await w.run())]).toEqual([]);
    expect(await w.look(id)).toMatchObject({ state: "done", counts: { added: 1 } });
  });

  it("the key of an import nobody resumes is erased after a month", async () => {
    const w = await world();
    w.server.add({ n: 11, name: "a.jpg", body: shot(1) });
    const { id } = ((await (await w.start()).json()) as { data: { id: string } }).data;
    await w.act(id, "cancel");
    pass(29 * DAY);
    await sweepImports(w.env as never);
    expect((await w.grants()).map((g) => g.status)).toEqual(["active"]);
    pass(2 * DAY);
    await sweepImports(w.env as never);
    expect((await w.grants()).map((g) => g.status)).toEqual(["revoked"]);
  });

  it("waits for storage that is full, and needs some it may write to", async () => {
    const w = await immichWorld();
    expect(await errorCode(await w.start())).toEqual([409, "no_writable_storage"]);
    const a = await w.bucket("a", "primary");
    w.server.add({ n: 11, name: "a.jpg", body: shot(1) });
    await w.patch(a, { capBytes: 1 });
    const { id } = ((await (await w.start()).json()) as { data: { id: string } }).data;
    expect(await w.work()).toEqual([]);
    expect(await w.look(id)).toMatchObject({ state: "failed", problem: "storage_full", counts: { failed: 0, waiting: 1 } });
  });
});

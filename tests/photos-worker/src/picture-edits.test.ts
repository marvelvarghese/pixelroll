import type { EditedPhoto, PhotoAlbum, PhotoAsset, PhotoAssetDetail, PhotoChanges, SavedPhotoEdit, SharedAsset, SharedLink, TimelineBucket } from "@saas/contracts/photos";
import { exifSegment, jpeg, movie, sof } from "../../media/src/build";
import { route } from "@photos-worker/router";
import { errorCode, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

afterEach(restoreGlobals);

// usr_owner's library; usr_admin and usr_viewer are others in the workspace.
const [ANA, BEN, CY] = ["usr_owner", "usr_admin", "usr_viewer"] as const;
let shot = 0;
const photo = (width = 4000, height = 3000) => jpeg(exifSegment({ 0x010f: { ascii: `Maker ${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 10:00:00" }, 0x9011: { ascii: "+00:00" } } } }), sof(width, height));
// As they are kept: without what changes nothing.
const WARMER = { version: 1, adjust: { warmth: 30 } };
const CROPPED = { version: 1, crop: { x: 0.25, width: 0.5 } };
const header = (edit: unknown) => Buffer.from(JSON.stringify(edit)).toString("base64url");

async function world() {
  const w = await photosWorld();
  await w.connect();
  const put = (id: string, edit: unknown, picture: Uint8Array, revision = 0, more: { actor?: string; type?: string } = {}) =>
    w.photos(`/assets/${id}/edit`, { method: "PUT", body: picture as never, headers: { "content-type": more.type ?? "image/jpeg", "x-pixelroll-edit": header(edit), "x-pixelroll-edit-revision": String(revision) }, ...(more.actor ? { actor: more.actor } : {}) });
  const edit = async (id: string, what: unknown, picture: Uint8Array, revision = 0, actor?: string): Promise<EditedPhoto> => {
    const res = await put(id, what, picture, revision, actor ? { actor } : {});
    const body = (await res.json()) as { data: EditedPhoto };
    if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body)}`);
    return body.data;
  };
  const file = async (id: string, part: string, actor?: string) => new Uint8Array(await (await w.photos(`/assets/${id}/${part}`, actor ? { actor } : {})).arrayBuffer());
  const undo = (id: string, revision: number) => w.photos(`/assets/${id}/edit?revision=${revision}`, { method: "DELETE" });
  const timeline = () => w.json<PhotoAsset[]>("/timeline/buckets/2023-05");
  const visit = (key: string, rest = "", init: RequestInit = {}) => route(new Request(`https://p/v1/public/photos/shares/${key}${rest}`, init), w.env as never);
  const rows = async <T = Record<string, unknown>>(sql: string) => (await (w.env.DB_IDX_00 as D1Database).prepare(sql).all<T>()).results;
  return { ...w, rows, put, edit, file, undo, timeline, visit };
}

describe("an edited photo", () => {
  it("shows the picture that was made, with the original one address away", async () => {
    const w = await world();
    const [original, picture] = [photo(), photo(2000, 3000)];
    const id = await w.add(original, "image/jpeg", { "x-pixelroll-filename": "beach.jpg" });
    await w.run();
    expect(await w.json(`/assets/${id}/edit`)).toBeNull();
    const before = await w.json<PhotoAsset>(`/assets/${id}`);
    expect(before.edit).toBeUndefined();

    const { asset, edit } = await w.edit(id, CROPPED, picture);
    expect(edit).toMatchObject({ edit: CROPPED, revision: 1, updatedBy: ANA, picture: { mime: "image/jpeg", sizeBytes: picture.length } });
    // What is said of the file stays the original's: a phone knows its photo by it.
    expect(asset).toMatchObject({ id, checksum: before.checksum, sizeBytes: original.length, originalName: "beach.jpg", takenAt: before.takenAt, visibility: "timeline", thumbnail: "ready", edit: { revision: 1, sizeBytes: picture.length } });
    // Its size is known once the picture was looked at, and the apps hear of it then.
    const { cursor } = await w.json<PhotoChanges>("/changes?since=now");
    await w.run();
    expect((await w.json<PhotoChanges>(`/changes?since=${cursor}`)).changes).toContainEqual(expect.objectContaining({ kind: "asset", op: "upsert", id, asset: expect.objectContaining({ width: 2000, height: 3000, edit: asset.edit }) }));
    expect(await w.json<PhotoAsset>(`/assets/${id}`)).toMatchObject({ width: 2000, height: 3000, thumbnail: "ready" });
    expect(await w.file(id, "original")).toEqual(original);
    expect(await w.file(id, "full")).toEqual(picture);
    // The last pictures that were made are of the edit.
    expect(w.seen.images.at(-1)!.bytes).toEqual(picture);
  });

  it("is one photo wherever photos are listed or counted", async () => {
    const w = await world();
    const id = await w.add(photo(), "image/jpeg");
    await w.edit(id, WARMER, photo());
    await w.run();
    expect((await w.timeline()).map((a) => a.id)).toEqual([id]);
    expect(await w.json<TimelineBucket[]>("/timeline/buckets")).toEqual([expect.objectContaining({ count: 1 })]);
    // As many copies as the rule wants, of both files.
    expect(await w.rows("SELECT DISTINCT replica_state FROM photos_asset")).toHaveLength(1);
    expect(await w.rows("SELECT id FROM photos_replica WHERE asset_id IS NOT NULL AND derivative_id IS NULL")).toHaveLength(2);
  });

  it("goes on from the edit that was seen, and refuses one that was not", async () => {
    const w = await world();
    const original = photo();
    const id = await w.add(original, "image/jpeg");
    const [phone, website] = [photo(), photo()];
    await w.edit(id, WARMER, phone);
    // The website had the photo open since before.
    expect(await errorCode(await w.put(id, CROPPED, website, 0))).toEqual([409, "conflict"]);
    expect(await errorCode(await w.undo(id, 0))).toEqual([409, "conflict"]);
    expect(await w.json<SavedPhotoEdit>(`/assets/${id}/edit`)).toMatchObject({ edit: WARMER, revision: 1 });
    // It looks at that edit, and saves over it. The first picture is gone, the original is not.
    expect((await w.edit(id, CROPPED, website, 1)).edit).toMatchObject({ edit: CROPPED, revision: 2 });
    await w.settled();
    expect(await w.file(id, "full")).toEqual(website);
    expect(await w.file(id, "original")).toEqual(original);
    expect(await w.rows("SELECT id FROM photos_asset")).toHaveLength(2);
    expect(await w.rows("SELECT id FROM photos_file_delete")).toHaveLength(0);
  });

  it("is saved once when two save at the same moment, or when an answer is lost", async () => {
    const w = await world();
    const id = await w.add(photo(), "image/jpeg");
    const [a, b] = [photo(), photo()];
    const both = await Promise.all([w.put(id, WARMER, a), w.put(id, CROPPED, b)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    await w.settled();
    expect(await w.rows("SELECT id FROM photos_asset")).toHaveLength(2);
    const won = both[0]!.status === 201 ? ([WARMER, a] as const) : ([CROPPED, b] as const);
    expect((await w.edit(id, won[0], won[1])).edit!.revision).toBe(1);
  });

  it("goes back to its original, and only what was made goes", async () => {
    const w = await world();
    const original = photo();
    const id = await w.add(original, "image/jpeg");
    await w.run();
    await w.edit(id, CROPPED, photo(2000, 3000));
    await w.run();
    expect((await w.undo(id, 1)).status).toBe(200);
    await w.settled();
    const back = await w.json<PhotoAsset>(`/assets/${id}`);
    expect(back).toMatchObject({ width: 4000, height: 3000, thumbnail: "ready", trashedAt: null });
    expect(back.edit).toBeUndefined();
    expect(await w.file(id, "full")).toEqual(original);
    expect(await w.rows("SELECT id FROM photos_asset")).toEqual([{ id }]);
    expect(await w.rows("SELECT asset_id FROM photos_picture_edit")).toEqual([]);
    // Asked again, there is nothing to take back.
    expect((await w.undo(id, 1)).status).toBe(200);
  });

  it("gives its original to its library's people only", async () => {
    const w = await world();
    const [original, picture] = [photo(), photo(2000, 3000)];
    const id = await w.add(original, "image/jpeg");
    await w.edit(id, CROPPED, picture);
    await w.run();
    const album = await w.post<PhotoAlbum>("/albums", { name: "Trip", assetIds: [id] });
    await w.json(`/albums/${album.id}/members/${BEN}`, { method: "PUT", body: JSON.stringify({ role: "viewer" }) });
    for (const part of ["original", "full"]) expect([part, await w.file(id, part, BEN)]).toEqual([part, picture]);
    const seen = await w.json<PhotoAssetDetail>(`/assets/${id}`, { actor: BEN });
    expect(seen).toMatchObject({ width: 2000, height: 3000, sizeBytes: picture.length });
    expect(seen.edit).toBeUndefined();
    expect(await w.json(`/assets/${id}/edit`, { actor: BEN })).toBeNull();
    expect(await errorCode(await w.put(id, WARMER, photo(), 1, { actor: BEN }))).toEqual([404, "asset_not_found"]);
    // Nor does a link give it away.
    const link = await w.post<SharedLink & { key: string }>("/shared-links", { albumId: album.id, allowDownload: true, showMetadata: true });
    const [shown] = ((await (await w.visit(link.key, "/assets")).json()) as { data: SharedAsset[] }).data;
    expect(shown).toMatchObject({ id, width: 2000, height: 3000, sizeBytes: picture.length });
    expect(new Uint8Array(await (await w.visit(link.key, `/assets/${id}/original`)).arrayBuffer())).toEqual(picture);
    expect((await w.visit(link.key, `/assets/${id}/full`)).status).toBe(404);
  });

  it("is downloaded as it looks", async () => {
    const w = await world();
    const [original, picture] = [photo(), photo()];
    const id = await w.add(original, "image/jpeg", { "x-pixelroll-filename": "beach.heic" });
    await w.edit(id, WARMER, picture);
    const zip = Buffer.from(await (await w.photos("/downloads:archive", { method: "POST", body: JSON.stringify({ assetIds: [id] }) })).arrayBuffer());
    expect([zip.includes(Buffer.from(picture)), zip.includes(Buffer.from(original)), zip.includes("beach.jpg")]).toEqual([true, false, true]);
  });

  it("takes its picture with it when it is locked, trashed, brought back and deleted", async () => {
    const w = await world();
    await w.share(BEN);
    const id = await w.add(photo(), "image/jpeg");
    await w.edit(id, WARMER, photo());
    await w.run();
    const [{ picture_id: picture }] = (await w.rows<{ picture_id: string }>("SELECT picture_id FROM photos_picture_edit")) as [{ picture_id: string }];
    expect((await w.photos(`/assets/${picture}/original`, { actor: BEN })).status).toBe(200);
    await w.post("/assets:update", { assetIds: [id], visibility: "locked" });
    for (const x of [id, picture]) expect((await w.photos(`/assets/${x}/original`, { actor: BEN })).status).toBe(404);
    // An edit of a locked photo is locked as well.
    await w.edit(id, CROPPED, photo(), 1);
    await w.settled();
    const [{ picture_id: second }] = (await w.rows<{ picture_id: string }>("SELECT picture_id FROM photos_picture_edit")) as [{ picture_id: string }];
    expect((await w.photos(`/assets/${second}/original`, { actor: BEN })).status).toBe(404);
    await w.post("/assets:update", { assetIds: [id], visibility: "timeline" });
    expect((await w.timeline()).map((a) => a.id)).toEqual([id]);

    await w.post("/assets:trash", { assetIds: [id] });
    expect(await w.timeline()).toEqual([]);
    expect(await errorCode(await w.put(id, WARMER, photo(), 2))).toEqual([404, "asset_not_found"]);
    await w.post("/assets:restore", { assetIds: [id] });
    expect(await w.json(`/assets/${id}/edit`)).toMatchObject({ revision: 2 });
    await w.post("/assets:trash", { assetIds: [id] });
    await w.post("/assets:delete", { assetIds: [id], deleteFilesNow: true });
    await w.settled();
    for (const t of ["photos_asset", "photos_picture_edit", "photos_replica", "photos_derivative"]) expect([t, await w.rows(`SELECT 1 FROM ${t}`)]).toEqual([t, []]);
  });

  it("loses its edit when it is given another file", async () => {
    const w = await world();
    const id = await w.add(photo(), "image/jpeg");
    await w.edit(id, WARMER, photo());
    await w.run();
    const other = photo(1000, 1000);
    expect((await w.photos(`/assets/${id}/original`, { method: "PUT", body: other as never, headers: { "content-type": "image/jpeg" } })).status).toBe(200);
    await w.settled();
    expect(await w.json(`/assets/${id}/edit`)).toBeNull();
    expect(await w.file(id, "full")).toEqual(other);
    expect(await w.rows("SELECT id FROM photos_asset")).toEqual([{ id }]);
  });
});

describe("what is refused", () => {
  it("says why", async () => {
    const w = await world();
    await w.json(`/libraries/${w.libraryId}/members/${CY}`, { method: "PUT", body: JSON.stringify({ role: "viewer" }) });
    const id = await w.add(photo(), "image/jpeg");
    expect(await errorCode(await w.put(id, { version: 1, adjust: {}, look: null, crop: null }, photo()))).toEqual([400, "validation_failed"]);
    expect(await errorCode(await w.photos(`/assets/${id}/edit`, { method: "PUT", body: photo() as never, headers: { "content-type": "image/jpeg", "x-pixelroll-edit": "not an edit" } }))).toEqual([400, "validation_failed"]);
    expect(await errorCode(await w.put(id, WARMER, movie({ created: 0 }), 0, { type: "video/mp4" }))).toEqual([415, "unsupported_media_type"]);
    expect(await errorCode(await w.put(id, WARMER, new Uint8Array()))).toEqual([400, "validation_failed"]);
    expect((await w.put(id, WARMER, photo(), 0, { actor: CY })).status).toBeGreaterThanOrEqual(403);
    const film = await w.add(movie({ created: 0 }), "video/mp4");
    expect(await errorCode(await w.put(film, WARMER, photo()))).toEqual([415, "unsupported_media_type"]);
    // A photo that is in the library by itself is not somebody's edit, too.
    const other = photo();
    await w.add(other, "image/jpeg");
    expect(await errorCode(await w.put(id, WARMER, other))).toEqual([409, "conflict"]);
    expect(await w.rows("SELECT asset_id FROM photos_picture_edit")).toEqual([]);
  });

  it("knows the picture of an edit when a phone sends it back as a photo", async () => {
    const w = await world();
    const id = await w.add(photo(), "image/jpeg");
    const picture = photo();
    await w.edit(id, WARMER, picture);
    const res = await w.upload(picture, "image/jpeg");
    expect(((await res.json()) as { data: { duplicate: boolean; asset: PhotoAsset } }).data).toMatchObject({ duplicate: true, asset: { id } });
    expect(await w.rows("SELECT id FROM photos_asset")).toHaveLength(2);
  });
});

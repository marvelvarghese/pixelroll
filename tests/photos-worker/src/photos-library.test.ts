import { inflateRawSync } from "node:zlib";
import type { DownloadPlan, FolderView, MapCluster, MapMarker, PhotoAlbum, PhotoAsset, PhotoAssetDetail, PhotoMemory, PhotoPlace, PhotosStats, PhotoStack, PhotoTag, SharedLink, TimelineBucket, UploadedAsset } from "@saas/contracts/photos";
import { countryName, nearestPlace } from "@saas/places";
import { NoPreview, previewJpeg } from "@photos-worker/ai/preview";
import { sweepJobs } from "@photos-worker/jobs";
import { deleteFiles, erase, sweepTrash } from "@photos-worker/trash";
import { aiResults, contextForTenant, indexScope } from "@saas/photos-db";
import { crc32, eachOnce } from "@photos-worker/zip";
import { route } from "@photos-worker/router";
import { bytes, exifSegment, jpeg, movie, sof, xmpSegment } from "../../media/src/build";
import { data, errorCode, OTHER_ORG, pass, restoreGlobals } from "./hub-world";
import { MediaRefusal, photosWorld } from "./photos-world";

afterEach(restoreGlobals);

const [BEN, CY] = ["usr_admin", "usr_viewer"] as const;
const KATHMANDU = { lat: 27.7172, lon: 85.324 };
const LISBON = { lat: 38.7223, lon: -9.1393 };
let shot = 0;

interface Shot {
  at?: string;
  zone?: string;
  make?: string;
  words?: string;
}
/** A JPEG no other test has. */
const photo = ({ at = "2023:05:01 10:00:00", zone = "+00:00", make = "Canon", words = "" }: Shot = {}) =>
  jpeg(exifSegment({ 0x010f: { ascii: make }, 0x0131: { ascii: `n${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: at }, 0x9011: { ascii: zone } } } }), ...(words ? [xmpSegment(words)] : []), sof(4000, 3000));
const keywords = (...k: string[]) => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:subject><rdf:Bag>${k.map((x) => `<rdf:li>${x}</rdf:li>`).join("")}</rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>`;

async function world() {
  const w = await photosWorld();
  await w.connect();
  const patch = <T>(path: string, body: unknown, actor?: string) => w.json<T>(path, { method: "PATCH", body: JSON.stringify(body), ...(actor ? { actor } : {}) });
  const code = async (path: string, method = "GET", body?: unknown, actor?: string) => errorCode(await w.photos(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(actor ? { actor } : {}) }));
  const add = async (o: Shot = {}, headers: Record<string, string> = {}) => w.add(photo(o), "image/jpeg", headers);
  const update = (assetIds: string[], change: Record<string, unknown>, actor?: string) => w.post<{ assets: PhotoAsset[]; refused: string[] }>("/assets:update", { assetIds, ...change }, actor);
  const search = async (filter: Record<string, unknown>, actor?: string) => (await w.post<PhotoAsset[]>("/search", filter, actor)).map((a) => a.id);
  const libraryOf = async (actor: string) => (await w.json<{ libraries: { id: string }[] }>("/tenants/current", { actor })).libraries[0]!.id;
  const detail = (id: string) => w.json<PhotoAssetDetail>(`/assets/${id}`);
  const months = async () => Object.fromEntries((await w.json<TimelineBucket[]>(`/libraries/${w.libraryId}/buckets`)).map((b) => [b.bucket, b.count]));
  const rows = async (table: string) => (await (w.env.DB_IDX_00 as D1Database).prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
  return { ...w, patch, code, addPhoto: add, update, search, libraryOf, detail, months, rows };
}

describe("tags", () => {
  it("names a tag by its whole path, finds what is under it, and renames and deletes the tags below with it", async () => {
    const w = await world();
    const [a, b, c] = [await w.addPhoto(), await w.addPhoto(), await w.addPhoto()];
    const nepal = await w.post<PhotoTag>("/tags", { name: " Places / Nepal ", color: "#FF8800" });
    expect(nepal).toMatchObject({ name: "Places/Nepal", color: "#ff8800" });
    expect((await w.post<PhotoTag>("/tags", { name: "places/nepal" })).id).toBe(nepal.id);
    const places = await w.post<PhotoTag>("/tags", { name: "Places" });
    await w.post("/tags", { name: "Placeholder" });
    expect(await w.post("/tags:assign", { tagIds: [nepal.id], assetIds: [a, b] })).toEqual({ changed: expect.arrayContaining([a, b]), refused: [] });
    await w.post("/tags:assign", { tagIds: [places.id], assetIds: [c] });
    expect((await w.search({ tag: "places" })).sort()).toEqual([a, b, c].sort());
    expect((await w.search({ tag: "Places/Nepal" })).sort()).toEqual([a, b].sort());
    expect(await w.search({ tag: "Place" })).toEqual([]);
    expect((await w.detail(a)).details.tags).toEqual([{ id: nepal.id, name: "Places/Nepal" }]);
    expect(await w.json<TimelineBucket[]>("/timeline/buckets?tag=Places")).toEqual([{ bucket: expect.any(String), count: 3 }]);

    await w.patch(`/tags/${places.id}`, { name: "Trips" });
    expect((await w.json<PhotoTag[]>("/tags")).map((t) => t.name)).toEqual(["Placeholder", "Trips", "Trips/Nepal"]);
    expect(await w.code(`/tags/${places.id}`, "PATCH", { name: "trips/old" })).toEqual([400, "validation_failed"]);
    expect(await w.code(`/tags/${places.id}`, "PATCH", { name: "placeholder" })).toEqual([409, "conflict"]);
    await w.post("/tags:unassign", { tagIds: [nepal.id], assetIds: [b] });
    expect((await w.search({ tag: "Trips/Nepal" }))).toEqual([a]);
    expect((await w.json<{ deleted: string[] }>(`/tags/${places.id}`, { method: "DELETE" })).deleted.sort()).toEqual([places.id, nepal.id].sort());
    expect(await w.rows("photos_asset_tag")).toBe(0);
  });

  it("keeps a person's tags theirs, and off photos that are not", async () => {
    const w = await world();
    const a = await w.addPhoto();
    const mine = await w.post<PhotoTag>("/tags", { name: "Private" });
    const bens = await w.post<PhotoTag>("/tags", { name: "Ben's" }, BEN);
    expect(await w.json("/tags", { actor: BEN })).toEqual([expect.objectContaining({ id: bens.id })]);
    for (const [path, method, body] of [[`/tags/${mine.id}`, "PATCH", { name: "x" }], [`/tags/${mine.id}`, "DELETE"], ["/tags:assign", "POST", { tagIds: [mine.id], assetIds: [a] }]] as const) expect(await w.code(path, method, body, BEN)).toEqual([404, "not_found"]);
    expect(await w.post("/tags:assign", { tagIds: [bens.id], assetIds: [a] }, BEN)).toEqual({ changed: [], refused: [a] });
    // Someone let into the library sees the photo, and not what its owner calls it.
    await w.share(BEN, "editor");
    await w.post("/tags:assign", { tagIds: [mine.id], assetIds: [a] });
    expect((await w.json<PhotoAssetDetail>(`/assets/${a}`, { actor: BEN })).details.tags).toEqual([]);
    expect(await w.search({ tag: "Private" }, BEN)).toEqual([]);
    expect(await w.search({ query: "private" }, BEN)).toEqual([]);
  });

  it("takes a file's own keywords as tags, once: one taken off stays off when the file is read again", async () => {
    const w = await world();
    const a = await w.addPhoto({ words: keywords("Beach", "family/kids") });
    await w.run();
    expect((await w.detail(a)).details.tags.map((t) => t.name)).toEqual(["Beach", "family/kids"]);
    const beach = (await w.json<PhotoTag[]>("/tags")).find((t) => t.name === "Beach")!;
    await w.post("/tags:unassign", { tagIds: [beach.id], assetIds: [a] });
    await (w.env.DB_IDX_00 as D1Database).batch([
      (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_asset SET pipeline_state = 'failed'"),
      (w.env.DB_IDX_00 as D1Database).prepare("INSERT INTO photos_job (tenant_id, asset_id, kind, library_id, state, updated_at) SELECT tenant_id, id, 'pipeline', library_id, 'failed', 0 FROM photos_asset"),
    ]);
    expect(await w.post("/jobs:retry", { assetIds: [a] })).toMatchObject({ started: 1 });
    expect(await w.run()).toEqual([]);
    expect((await w.detail(a)).details.tags.map((t) => t.name)).toEqual(["family/kids"]);
  });
});

describe("stacks", () => {
  it("shows photos as one, moves a photo from stack to stack, and ends a stack of one", async () => {
    const w = await world();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(await w.addPhoto({ at: `2023:05:01 10:00:0${i}` }));
    await w.run();
    const [a, b, c, d] = ids as [string, string, string, string];
    const one = await w.post<PhotoStack>("/stacks", { assetIds: [a, b, c], primaryAssetId: b });
    expect(one.assets.map((x) => x.id)).toEqual([b, a, c]);
    expect(one.assets[1]!.stack).toEqual({ id: one.id, primaryAssetId: b, count: 3 });
    expect(await w.search({ collapseStacks: true })).toEqual([d, b]);
    expect(await w.json<TimelineBucket[]>("/timeline/buckets?stacks=collapse")).toEqual([{ bucket: "2023-05", count: 2 }]);

    const two = await w.post<PhotoStack>("/stacks", { assetIds: [d, b] });
    expect((await w.json<PhotoStack>(`/stacks/${one.id}`)).assets.map((x) => x.id)).toEqual([a, c]);
    expect((await w.patch<PhotoStack>(`/stacks/${two.id}`, { primaryAssetId: b })).primaryAssetId).toBe(b);
    expect(await w.code(`/stacks/${two.id}`, "PATCH", { primaryAssetId: a })).toEqual([400, "validation_failed"]);
    await w.post("/stacks:remove", { assetIds: [a] });
    expect(await w.code(`/stacks/${one.id}`)).toEqual([404, "not_found"]);
    expect((await w.json<PhotoAsset>(`/assets/${c}`)).stack).toBeNull();
    await w.json(`/stacks/${two.id}`, { method: "DELETE" });
    expect(await w.search({ collapseStacks: true })).toHaveLength(4);
  });

  it("stacks only photos of one's own, and is not another person's to see or change", async () => {
    const w = await world();
    const [a, b] = [await w.addPhoto(), await w.addPhoto()];
    expect(await w.code("/stacks", "POST", { assetIds: [a, b] }, BEN)).toEqual([404, "asset_not_found"]);
    const s = await w.post<PhotoStack>("/stacks", { assetIds: [a, b] });
    for (const [method, body] of [["GET"], ["PATCH", { primaryAssetId: a }], ["DELETE"]] as const) expect(await w.code(`/stacks/${s.id}`, method, body, BEN)).toEqual([404, "not_found"]);
    expect(await w.code("/stacks", "POST", { assetIds: [a] })).toEqual([400, "validation_failed"]);
  });
});

describe("memories", () => {
  it("remembers this day in years past, by the camera's clock, and what a person said of it", async () => {
    const w = await world();
    // Late on 3 May in Honolulu is 4 May in UTC; early on 3 May in Auckland is 2 May.
    const hawaii = await w.addPhoto({ at: "2020:05:03 22:00:00", zone: "-10:00" });
    const auckland = await w.addPhoto({ at: "2021:05:03 06:00:00", zone: "+12:00" });
    const dayAfter = await w.addPhoto({ at: "2020:05:04 09:00:00" });
    const archived = await w.addPhoto({ at: "2019:05:03 09:00:00" });
    await w.addPhoto({ at: "2024:05:03 09:00:00" });
    await w.run();
    await w.update([archived], { visibility: "archive" });
    const on = async (date: string) => (await w.json<PhotoMemory[]>(`/memories?date=${date}`)).map((m) => [m.day, m.assets.map((a) => a.id)]);
    expect(await on("2024-05-03")).toEqual([["2021-05-03", [auckland]], ["2020-05-03", [hawaii]]]);
    expect(await on("2024-05-04")).toEqual([["2020-05-04", [dayAfter]]]);
    expect(await w.json("/memories?date=2024-05-03", { actor: BEN })).toEqual([]);

    await w.patch("/memories/2021-05-03", { saved: true, seen: true });
    await w.patch("/memories/2020-05-03", { hidden: true });
    expect(await w.json<PhotoMemory[]>("/memories?date=2024-05-03")).toEqual([expect.objectContaining({ day: "2021-05-03", saved: true, seen: true })]);
    expect((await w.json<PhotoMemory[]>("/memories:saved")).map((m) => m.day)).toEqual(["2021-05-03"]);
    expect(await w.code("/memories?date=2023-02-30")).toEqual([400, "validation_failed"]);
    expect(await w.code("/memories/2023-02-30", "PATCH", { saved: true })).toEqual([400, "validation_failed"]);
    expect(await on("2024-02-29")).toEqual([]);
  });
});

describe("changing photos", () => {
  it("corrects when and where, moves the photo to its month, and keeps that when the file is read again", async () => {
    const w = await world();
    const a = await w.addPhoto({ at: "2023:05:01 10:00:00" });
    // Before its pipeline has run, and it is not undone by it.
    await w.update([a], { takenAt: "2001-07-04T18:30:00+05:45", place: KATHMANDU, title: "Rooftop", rating: 4 });
    expect(await w.months()).toEqual({ "2001-07": 1 });
    await w.run();
    expect(await w.months()).toEqual({ "2001-07": 1 });
    const d = await w.detail(a);
    expect(d).toMatchObject({ takenAt: "2001-07-04T12:45:00.000Z", details: { make: "Canon", title: "Rooftop", rating: 4, localTime: "2001-07-04T18:30:00", timeZone: "+05:45", place: { ...KATHMANDU, city: "Kathmandu", country: "NP" } } });
    expect([...d.details.edited].sort()).toEqual(["place", "rating", "takenAt", "title"]);
    await w.update([a], { place: null, title: null });
    const after = (await w.detail(a)).details;
    expect(after.place).toBeNull();
    expect(after.title).toBeUndefined();
    for (const bad of [{ takenAt: "2001-07-04" }, { takenAt: "2001-07-04T18:30:00" }, { takenAt: "9999-01-01T00:00:00Z" }, { place: { lat: 91, lon: 0 } }, { rating: 6 }, { visibility: "hidden" }, {}]) expect(await w.code("/assets:update", "POST", { assetIds: [a], ...bad })).toEqual([400, "validation_failed"]);
  });

  it("gives photos from before their town, folder and tags, once", async () => {
    const w = await world();
    const a = await w.addPhoto({ words: keywords("Old") });
    await w.run();
    const db = w.env.DB_IDX_00 as D1Database;
    await db.batch(["photos_asset_folder", "photos_asset_tag", "photos_asset_place"].map((t) => db.prepare(`DELETE FROM ${t}`)));
    const night = Date.UTC(2026, 11, 25, 4);
    await db.prepare("UPDATE photos_asset_media SET processed_at = ?").bind(night).run();
    expect(await sweepJobs(w.env as never, night)).toBe(1);
    expect(await w.run()).toEqual([]);
    expect((await w.detail(a)).details).toMatchObject({ folder: "2023/05", tags: [{ name: "Old" }] });
    expect(await sweepJobs(w.env as never, night + 1)).toBe(0);
  });

  it("keeps what a person changed when a file's picture cannot be made", async () => {
    const w = await world();
    w.trouble.images = new Error("down");
    const a = await w.addPhoto({ at: "2023:05:01 10:00:00" });
    await w.update([a], { takenAt: "2001-07-04T18:30:00+05:45", place: KATHMANDU });
    expect(await w.run()).toHaveLength(1);
    expect(await w.detail(a)).toMatchObject({ takenAt: "2001-07-04T12:45:00.000Z", thumbnail: "icon", details: { make: "Canon", place: { city: "Kathmandu" } } });
    expect(await w.months()).toEqual({ "2001-07": 1 });
  });

  it("archives and locks: out of the timeline, and locked for its owner alone", async () => {
    const w = await world();
    const [a, b, c] = [await w.addPhoto(), await w.addPhoto(), await w.addPhoto()];
    await w.run();
    await w.share(BEN, "editor");
    expect((await w.update([a], { visibility: "archive", favourite: true })).assets[0]).toMatchObject({ visibility: "archive", archived: true, favourite: true });
    await w.update([b], { visibility: "locked" });
    expect(await w.months()).toEqual({ "2023-05": 1 });
    expect(await w.search({ visibility: "archive" })).toEqual([a]);
    expect(await w.search({ visibility: "locked" })).toEqual([b]);
    // An editor of the library cannot see, change or bring back what its owner locked, nor lock what is not theirs.
    expect(await w.search({ visibility: "locked" }, BEN)).toEqual([]);
    for (const path of [`/assets/${b}`, `/assets/${b}/original`]) expect(await w.code(path, "GET", undefined, BEN)).toEqual([404, "asset_not_found"]);
    expect((await w.update([b], { visibility: "timeline" }, BEN)).refused).toEqual([b]);
    expect((await w.update([c], { visibility: "locked" }, BEN)).refused).toEqual([c]);
    expect((await w.update([c], { visibility: "archive" }, BEN)).refused).toEqual([]);
    expect((await w.update([a], { favourite: false }, CY)).refused).toEqual([a]);
  });

  it("tells an editor nothing about someone's locked photo when they have the same file", async () => {
    const w = await world();
    const file = photo();
    const a = await w.add(file, "image/jpeg", { "x-pixelroll-filename": "private.jpg" });
    await w.run();
    await w.share(BEN, "editor");
    const sha1 = Buffer.from(await crypto.subtle.digest("SHA-1", file as never)).toString("hex");
    const check = (actor?: string) => w.post<{ found: Record<string, unknown> }>(`/libraries/${w.libraryId}/assets:check`, { checksums: [sha1] }, actor);
    expect(await check(BEN)).toEqual({ found: { [sha1]: { assetId: a, trashed: false } } });
    await w.update([a], { visibility: "locked" });
    expect(await check(BEN)).toEqual({ found: {} });
    const res = await w.upload(file, "image/jpeg", {}, BEN);
    const said = await res.text();
    expect(res.status).toBe(409);
    for (const word of [a, "private.jpg", "2023", "locked"]) expect(said).not.toContain(word);
    // Its owner is told, as before.
    expect(await check()).toEqual({ found: { [sha1]: { assetId: a, trashed: false } } });
    expect((await w.upload(file, "image/jpeg")).status).toBe(200);
  });

  it("locks a live photo's video with it, and shows only the photo", async () => {
    const w = await world();
    const clip = await w.add(movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1) }), "video/quicktime");
    const still = await w.addPhoto({}, { "x-pixelroll-live-video": clip });
    await w.run();
    await w.share(BEN, "viewer");
    expect((await w.photos(`/assets/${clip}/original`, { actor: BEN })).status).toBe(200);
    await w.update([still], { visibility: "locked" });
    for (const id of [still, clip]) expect(await w.code(`/assets/${id}/original`, "GET", undefined, BEN)).toEqual([404, "asset_not_found"]);
    expect(await w.search({ visibility: "locked" })).toEqual([still]);
    expect((await w.photos(`/assets/${still}/motion`)).status).toBe(200);
    // Asked for by its own id, the video still does not become a photo in the timeline.
    await w.update([clip], { visibility: "timeline" });
    await w.update([still], { visibility: "timeline" });
    expect(await w.months()).toEqual({ "2023-05": 1 });
  });
});

describe("search, places and the map", () => {
  async function places() {
    const w = await world();
    const nepal = await w.addPhoto({ at: "2023:05:01 10:00:00", make: "Canon" }, { "x-pixelroll-filename": "stupa.jpg", "x-pixelroll-folder": encodeURIComponent("Trips/Nepal 2023") });
    const lisbon = await w.addPhoto({ at: "2022:03:01 10:00:00", make: "Apple" }, { "x-pixelroll-filename": "tram.jpg", "x-pixelroll-folder": "/Trips//../Portugal/" });
    const plain = await w.addPhoto({ at: "2021:01:01 10:00:00", make: "Apple" }, { "x-pixelroll-filename": "100% done_%.jpg", "x-pixelroll-taken-at": "2021-01-01T10:00:00Z" });
    await w.run();
    await w.update([nepal], { place: KATHMANDU, description: "Morning at the temple" });
    await w.update([lisbon], { place: LISBON, rating: 5 });
    return { ...w, nepal, lisbon, plain };
  }

  it("finds photos by any of their words, and by what is known of them", async () => {
    const w = await places();
    expect(await w.search({})).toEqual([w.nepal, w.lisbon, w.plain]);
    expect(await w.search({ order: "asc" })).toEqual([w.plain, w.lisbon, w.nepal]);
    expect(await w.search({ query: "temple kathmandu CANON" })).toEqual([w.nepal]);
    expect(await w.search({ query: "temple lisbon" })).toEqual([]);
    expect(await w.search({ query: "%" })).toEqual([w.plain]);
    expect(await w.search({ make: "apple" })).toEqual([w.lisbon, w.plain]);
    expect(await w.search({ make: "Apple", hasPlace: false })).toEqual([w.plain]);
    expect(await w.search({ country: "PT", rating: 4 })).toEqual([w.lisbon]);
    expect(await w.search({ takenAfter: "2022-01-01T00:00:00Z", takenBefore: "2023-01-01T00:00:00Z" })).toEqual([w.lisbon]);
    const album = await w.post<PhotoAlbum>("/albums", { name: "A", assetIds: [w.nepal] });
    expect(album.assetCount).toBe(1);
    expect(await w.search({ notInAlbum: true })).toEqual([w.lisbon, w.plain]);
    for (const bad of [{ takenAfter: "soon" }, { kinds: ["painting"] }, { libraryId: await w.libraryOf(BEN) }, { rating: 0 }, { limit: 501 }, { favourite: "yes" }, { cursor: "x" }]) expect(await w.code("/search", "POST", bad)).toEqual([400, "validation_failed"]);
    expect(await w.search({}, BEN)).toEqual([]);
    expect(await w.json("/search/suggestions?field=make&prefix=ap")).toEqual([{ value: "Apple", count: 2 }]);
    expect(await w.json("/search/suggestions?field=country")).toEqual(expect.arrayContaining([{ value: "NP", count: 1, label: "Nepal" }]));
    expect(await w.json("/search/suggestions?field=city", { actor: BEN })).toEqual([]);
    expect(await w.code("/search/suggestions?field=owner_id")).toEqual([400, "validation_failed"]);
  });

  it("pages through results without losing or repeating one", async () => {
    const w = await world();
    const ids = new Set<string>();
    for (let i = 0; i < 7; i++) ids.add(await w.addPhoto({ at: "2023:05:01 10:00:00" }));
    await w.run();
    for (const by of ["takenAt", "addedAt"]) {
      const seen: string[] = [];
      for (let cursor: string | null | undefined; cursor !== null; ) {
        const res = (await (await w.photos("/search", { method: "POST", body: JSON.stringify({ limit: 3, by, ...(cursor ? { cursor } : {}) }) })).json()) as { data: PhotoAsset[]; meta: { cursor: string | null } };
        seen.push(...res.data.map((a) => a.id));
        cursor = res.meta.cursor;
      }
      expect(seen).toHaveLength(7);
      expect(new Set(seen)).toEqual(ids);
    }
  });

  it("puts photos on the map, and says where they are by country and town", async () => {
    const w = await places();
    expect(await w.json<MapMarker[]>("/map/markers")).toEqual([{ assetId: w.nepal, ...KATHMANDU, city: "Kathmandu", state: expect.any(String), country: "NP" }, expect.objectContaining({ assetId: w.lisbon, city: "Lisbon", country: "PT" })]);
    expect((await w.json<MapMarker[]>("/map/markers?box=-20,30,0,45")).map((m) => m.assetId)).toEqual([w.lisbon]);
    // Across the date line: from 80°E round to 100°W.
    expect((await w.json<MapMarker[]>("/map/markers?box=80,0,-100,45")).map((m) => m.assetId)).toEqual([w.nepal]);
    expect(await w.json<MapCluster[]>("/map/clusters?zoom=0")).toHaveLength(2);
    expect(await w.json<MapCluster[]>("/map/clusters?zoom=4&box=80,20,90,30")).toEqual([{ count: 1, ...KATHMANDU, coverAssetId: w.nepal }]);
    expect(await w.json<PhotoPlace[]>("/places")).toEqual(expect.arrayContaining([{ country: "NP", countryName: "Nepal", state: null, city: null, count: 1, coverAssetId: w.nepal }]));
    expect(await w.json<PhotoPlace[]>("/places?country=PT")).toEqual([expect.objectContaining({ city: "Lisbon", count: 1 })]);
    for (const path of ["/map/markers", "/map/clusters?zoom=3", "/places"]) expect(await w.json(path, { actor: BEN })).toEqual([]);
    for (const path of ["/map/markers?box=1,2,3", "/map/clusters", "/map/clusters?zoom=21", "/places?country=Nepal"]) expect(await w.code(path)).toEqual([400, "validation_failed"]);
  });

  it.each([
    ["the middle of a city, not the parish it is in", 38.7223, -9.1393, "Lisbon", "PT"],
    ["a city's harbour, not the village across it", 18.922, 72.8347, "Mumbai", "IN"],
    ["a city beside a larger one", 37.8716, -122.2728, "Berkeley", "US"],
    ["a small country inside a city of another", 41.9022, 12.4533, "Vatican City", "VA"],
    ["the middle of the sea", 30, -40, undefined, undefined],
    ["no place on Earth", 91, 0, undefined, undefined],
  ])("names %s", async (_, lat, lon, city, country) => {
    const p = await nearestPlace(lat, lon);
    expect([p?.city, p?.country]).toEqual([city, country]);
  });

  it("names a country by its code, and an unknown code by itself", () => {
    expect([countryName("NP"), countryName("QQ"), countryName("")]).toEqual(["Nepal", "QQ", ""]);
  });

  it("shows a library by folder: the one a photo came from, or the month it is filed under", async () => {
    const w = await places();
    const at = (path: string) => w.json<FolderView>(`/libraries/${w.libraryId}/folders?path=${encodeURIComponent(path)}`);
    expect((await at("")).folders).toEqual([{ name: "2021", path: "2021", count: 1 }, { name: "Trips", path: "Trips", count: 2 }]);
    expect(await at("Trips")).toMatchObject({ folders: [{ name: "Nepal 2023", path: "Trips/Nepal 2023", count: 1 }, { name: "Portugal", path: "Trips/Portugal", count: 1 }], assets: [] });
    expect((await at("Trips/Nepal 2023")).assets.map((a) => a.id)).toEqual([w.nepal]);
    expect((await at("Trip")).folders).toEqual([]);
    expect(await w.code(`/libraries/${w.libraryId}/folders`, "GET", undefined, BEN)).toEqual([404, "not_found"]);
  });

  it("says that people and search by meaning need a model", async () => {
    const w = await world();
    for (const path of ["/search/smart", "/people", "/people/per_1/assets", "/faces"]) expect(await w.code(path)).toEqual([409, "feature_off"]);
    expect(await w.code("/peoples")).toEqual([404, "not_found"]);
  });
});

describe("the trash", () => {
  it("holds photos out of everything and gives them back as they were", async () => {
    const w = await world();
    const [a, b] = [await w.addPhoto(), await w.addPhoto()];
    await w.run();
    const album = await w.post<PhotoAlbum>("/albums", { name: "A", assetIds: [a, b] });
    // Only what is in the trash can go for good.
    expect(await w.post("/assets:delete", { assetIds: [a] })).toEqual({ changed: [], refused: [a] });
    expect(await w.rows("photos_asset")).toBe(2);
    expect(await w.post("/assets:trash", { assetIds: [a] })).toEqual({ changed: [a], refused: [] });
    expect(await w.months()).toEqual({ "2023-05": 1 });
    expect((await w.json<PhotoAsset[]>("/trash")).map((x) => x.id)).toEqual([a]);
    expect((await w.json<PhotoAlbum>(`/albums/${album.id}`)).assetCount).toBe(1);
    expect(await w.search({})).toEqual([b]);
    expect((await w.json<PhotosStats>("/statistics"))).toMatchObject({ timeline: { total: 1, images: 1, videos: 0 }, trash: { total: 1 }, albums: { owned: 1, sharedWithMe: 0 } });
    await w.post("/assets:restore", { assetIds: [a] });
    expect(await w.months()).toEqual({ "2023-05": 2 });
    expect((await w.json<PhotoAlbum>(`/albums/${album.id}`)).assetCount).toBe(2);
    expect((await w.events()).map((e) => e.type).filter((t) => t.startsWith("photos.asset."))).toEqual(["photos.asset.created", "photos.asset.created", "photos.asset.trashed", "photos.asset.restored"]);
  });

  it("is only for people who can change the library", async () => {
    const w = await world();
    const a = await w.addPhoto();
    await w.share(CY, "viewer");
    for (const actor of [BEN, CY]) expect(await w.post("/assets:trash", { assetIds: [a] }, actor)).toEqual({ changed: [], refused: [a] });
    await w.post("/assets:trash", { assetIds: [a] });
    for (const actor of [BEN, CY]) {
      expect(await w.json("/trash", { actor })).toEqual([]);
      for (const act of ["restore", "delete"]) expect(await w.post(`/assets:${act}`, { assetIds: [a] }, actor)).toEqual({ changed: [], refused: [a] });
      expect(await w.post("/trash:empty", {}, actor)).toEqual({ changed: 0, more: false });
    }
    await w.settled();
    expect(await w.rows("photos_asset")).toBe(1);

  });

  it("is not seen by who only looks at the library, by any road; what they added themselves is", async () => {
    const w = await world();
    await w.share(CY, "editor");
    const [anas, cys] = [await w.addPhoto(), await w.add(photo(), "image/jpeg", {}, CY)];
    await w.post("/assets:trash", { assetIds: [anas, cys] });
    const sees = async (actor: string) => ({
      search: (await w.search({ trashed: true }, actor)).sort(),
      inLibrary: (await w.search({ trashed: true, libraryId: w.libraryId }, actor)).sort(),
      list: (await w.json<PhotoAsset[]>("/trash", { actor })).map((x) => x.id).sort(),
      count: (await w.json<PhotosStats>("/statistics", { actor })).trash.total,
      open: (await Promise.all([anas, cys].map(async (id) => ((await w.photos(`/assets/${id}`, { actor })).status === 200 ? [id] : [])))).flat().sort(),
    });
    const both = [anas, cys].sort();
    expect(await sees(CY)).toEqual({ search: both, inLibrary: both, list: both, count: 2, open: both });
    await w.share(CY, "viewer");
    expect(await sees(CY)).toEqual({ search: [cys], inLibrary: [cys], list: [cys], count: 1, open: [cys] });
    expect((await w.photos(`/assets/${anas}/original`, { actor: CY })).status).toBe(404);
    // Out of the trash, they see it again.
    await w.post("/assets:restore", { assetIds: [anas] });
    expect(await w.search({}, CY)).toEqual([anas]);
    expect(await w.code("/search", "POST", { trashed: "yes" })).toEqual([400, "validation_failed"]);
  });

  it("lets an editor trash and restore, and not destroy what someone else added", async () => {
    const w = await world();
    await w.share(BEN, "editor");
    const [anas, bens] = [await w.addPhoto(), await w.add(photo(), "image/jpeg", {}, BEN)];
    expect((await w.photos(`/assets/${anas}/original`, { method: "PUT", body: photo() as never, headers: { "content-type": "image/jpeg" }, actor: BEN })).status).toBe(403);
    expect(await w.post("/assets:trash", { assetIds: [anas, bens] }, BEN)).toMatchObject({ refused: [] });
    expect(await w.post("/trash:empty", {}, BEN)).toEqual({ changed: 0, more: false });
    expect(await w.post("/assets:delete", { assetIds: [anas, bens] }, BEN)).toEqual({ changed: [bens], refused: [anas] });
    expect(await w.post("/assets:restore", { assetIds: [anas] }, BEN)).toEqual({ changed: [anas], refused: [] });
  });

  it("deletes for good: every row, then every file, with a live photo's video", async () => {
    const w = await world();
    const clip = await w.add(movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1) }), "video/quicktime");
    const still = await w.addPhoto({ words: keywords("Beach") }, { "x-pixelroll-live-video": clip });
    const [kept, third] = [await w.addPhoto(), await w.addPhoto()];
    await w.run();
    const album = await w.post<PhotoAlbum>("/albums", { name: "A", assetIds: [still, kept] });
    await w.post(`/albums/${album.id}/activities`, { kind: "comment", text: "!", assetId: still });
    await w.post<SharedLink>("/shared-links", { assetIds: [still] });
    await w.post("/stacks", { assetIds: [still, kept, third] });
    await w.update([still], { place: LISBON });
    const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
    const ai = aiResults(w.env as never, ctx);
    for (const id of [still, kept]) await ai.run(ai.saveStatements({ libraryId: w.libraryId, assetId: id, task: "ocr", modelId: "m", connectionId: "aic_1", body: "passport number", tags: [] }, 1));
    const before = w.s3.objects.size;
    await w.post("/assets:trash", { assetIds: [still] });
    // A second person's page may still show it: a delete that comes twice does no harm.
    const [x, y] = await Promise.all([w.post<{ changed: string[] }>("/assets:delete", { assetIds: [still] }), w.post<{ changed: string[] }>("/assets:delete", { assetIds: [still] })]);
    expect([...x.changed, ...y.changed]).toContain(still);
    await w.settled();
    for (const id of [still, clip]) expect(await w.code(`/assets/${id}`)).toEqual([404, "asset_not_found"]);
    // What was made of them went at once. The two files themselves are in the bucket's trash, until that is emptied.
    await w.keepers.ring();
    const trash = [...w.s3.objects.keys()].filter((k) => k.includes("/.photos/trash/"));
    expect(trash).toHaveLength(2);
    expect(before - w.s3.objects.size).toBeGreaterThanOrEqual(4);
    const [con] = await data<{ id: string }[]>(await w.call("/storage/connections"));
    await w.call(`/storage/connections/${con!.id}/trash:empty`, "POST");
    await w.keepers.ring();
    expect(await w.rows("photos_trash_file")).toBe(0);
    // The still's original, thumbnail and preview, and the video's original and still pictures.
    expect(before - w.s3.objects.size).toBeGreaterThanOrEqual(6);
    expect([...w.s3.objects.keys()].filter((k) => k.includes(still) || k.includes(clip))).toEqual([]);
    expect(await w.rows("photos_file_delete")).toBe(0);
    // What a model read in it goes with it.
    for (const t of ["photos_ai_result", "photos_ai_text"]) expect([t, await w.rows(t)]).toEqual([t, 1]);
    for (const t of ["photos_asset_tag", "photos_asset_place", "photos_asset_edit", "photos_activity"]) expect([t, await w.rows(t)]).toEqual([t, 0]);
    expect(await w.rows("photos_stack_asset")).toBe(2);
    expect((await w.json<PhotoAlbum>(`/albums/${album.id}`)).assetCount).toBe(1);
    expect((await w.photos(`/assets/${kept}/original`)).status).toBe(200);
  });

  it("empties itself after 30 days, and asks a provider that was down again", async () => {
    const w = await world();
    const [a, b] = [await w.addPhoto(), await w.addPhoto()];
    await w.run();
    await w.post("/assets:trash", { assetIds: [a, b] });
    const day = 86_400_000;
    expect(await sweepTrash(w.env as never, Date.now() + 29 * day)).toEqual({ photos: 0, files: 0 });
    const up = globalThis.fetch;
    globalThis.fetch = (async (u: RequestInfo | URL, i?: RequestInit) => ((i?.method ?? (u instanceof Request ? u.method : "GET")) === "DELETE" ? new Response("", { status: 503 }) : up(u, i))) as typeof fetch;
    const files = w.s3.objects.size;
    expect((await sweepTrash(w.env as never, Date.now() + 31 * day)).photos).toBe(2);
    await w.keepers.ring();
    // Copied to the trash, and not yet gone from where they were.
    expect(w.s3.objects.size).toBe(files + 2);
    expect([await w.rows("photos_file_delete"), await w.rows("photos_trash_file")]).toEqual([4, 2]);
    globalThis.fetch = up;
    await sweepTrash(w.env as never, Date.now() + 33 * day);
    expect(await w.rows("photos_file_delete")).toBe(0);
    pass(day);
    await w.keepers.ring();
    expect(w.s3.objects.size).toBe(files - 4);
    pass(8 * day);
    await w.keepers.ring();
    expect(await w.rows("photos_trash_file")).toBe(0);
    expect(w.s3.objects.size).toBe(files - 6);
  });

  it("never deletes a photo restored in time, nor one claimed by another delete", async () => {
    const w = await world();
    const [a, b] = [await w.addPhoto(), await w.addPhoto()];
    await w.run();
    const db = w.env.DB_IDX_00 as D1Database;
    const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
    const s = indexScope(w.env as never, ctx);
    await w.post("/assets:trash", { assetIds: [a, b] });
    // The cron had read both; then one came back.
    await w.post("/assets:restore", { assetIds: [a] });
    expect(await erase(w.env as never, ctx, s, [a, b], "r")).toEqual([b]);
    expect((await w.photos(`/assets/${a}/original`)).status).toBe(200);
    // Trashed again only just now, and the cron takes what is 30 days old.
    await w.post("/assets:trash", { assetIds: [a] });
    expect(await erase(w.env as never, ctx, s, [a], "r", Date.now() - 1000)).toEqual([]);
    // Someone else is deleting it: not to be restored, nor deleted twice, unless that stopped long ago.
    await db.prepare("UPDATE photos_asset SET trashed_at = 7, updated_at = ? WHERE id = ?").bind(Date.now(), a).run();
    expect(await w.post("/assets:restore", { assetIds: [a] })).toEqual({ changed: [], refused: [a] });
    expect(await w.post("/assets:delete", { assetIds: [a] })).toEqual({ changed: [], refused: [a] });
    await db.prepare("UPDATE photos_asset SET updated_at = 0 WHERE id = ?").bind(a).run();
    expect((await sweepTrash(w.env as never)).photos).toBe(1);
    // What was made from them is gone; the photos' own files wait in the storage's trash, once each.
    const noted = (await db.prepare("SELECT path FROM photos_trash_file ORDER BY path").all<{ path: string }>()).results.map((r) => r.path);
    expect(noted).toHaveLength(2);
    expect([...w.s3.objects.keys()].sort()).toEqual(noted);
  });

  it("never deletes a file that a photo names, and deletes each file once", async () => {
    const w = await world();
    const [a, b] = [await w.addPhoto(), await w.addPhoto()];
    await w.run();
    const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
    const s = indexScope(w.env as never, ctx);
    await (w.env.DB_IDX_00 as D1Database).prepare("INSERT INTO photos_file_delete (id, tenant_id, connection_id, path, size_bytes, created_at) SELECT 'fdl_' || id, tenant_id, connection_id, path, 1, 0 FROM photos_replica WHERE asset_id = ?").bind(a).run();
    await deleteFiles(w.env as never, ctx, s, 100, "r");
    expect(await w.rows("photos_file_delete")).toBe(0);
    expect((await w.photos(`/assets/${a}/original`)).status).toBe(200);

    await w.post("/assets:trash", { assetIds: [b] });
    await erase(w.env as never, ctx, s, [b], "r");
    w.s3.requests.length = 0;
    await Promise.all([1, 2, 3].map(() => deleteFiles(w.env as never, ctx, s, 100, "r")));
    // The thumbnail and the preview; the photo's own file is for the storage's trash.
    expect(w.s3.requests.filter((r) => r.method === "DELETE").map((r) => String(r.url).split("/").pop()).sort()).toEqual(["preview.webp", "thumb.webp"]);
    expect(await w.rows("photos_trash_file")).toBe(1);
  });

  it("keeps a live photo's video for the photo that has it", async () => {
    const w = await world();
    const clip = await w.add(movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1) }), "video/quicktime");
    const [still, other] = [await w.addPhoto({}, { "x-pixelroll-live-video": clip }), await w.addPhoto()];
    expect((await w.upload(photo(), "image/jpeg", { "x-pixelroll-live-video": clip })).status).toBe(400);
    await w.run();
    // As two stills joined at the same moment could have left it.
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_asset_media SET motion_asset_id = ? WHERE asset_id = ?").bind(clip, other).run();
    await w.post("/assets:trash", { assetIds: [other] });
    await w.post("/assets:delete", { assetIds: [other] });
    await w.settled();
    expect((await w.photos(`/assets/${still}/motion`)).status).toBe(200);
  });

  it("drops what the pipeline made of a photo deleted while it ran", async () => {
    const w = await world();
    const a = await w.addPhoto();
    const images = w.env.IMAGES as { input: unknown };
    const input = images.input as (s: ReadableStream) => unknown;
    let once = true;
    images.input = (s: ReadableStream) => {
      if (once) {
        once = false;
        void w.post("/assets:trash", { assetIds: [a] }).then(() => w.post("/assets:delete", { assetIds: [a] }));
      }
      return input(s);
    };
    const running = w.run();
    expect(await running).toEqual([]);
    await w.settled();
    await sweepTrash(w.env as never, Date.now() + 86_400_000);
    expect(await w.rows("photos_asset")).toBe(0);
    await w.keepers.ring();
    // The photo's own file is in the bucket's trash; nothing else of it is left.
    expect([...w.s3.objects.keys()].filter((k) => k.includes(a) && !k.includes("/.photos/trash/"))).toEqual([]);
  });
});

describe("storage-hub's delete", () => {
  it("removes a file, gives its bytes back, and does not mind one already gone; a read-only connection keeps its files", async () => {
    const w = await photosWorld();
    const con = await w.connect({ capBytes: 1000 });
    const at = `/v1/internal/tenants/${w.tenantId}/connections/${con.id}/objects`;
    const sized = (n: number) => bytes(photo(), new Uint8Array(n)).slice(0, n);
    const file = sized(700);
    const first = await w.add(file, "image/jpeg");
    expect((await w.upload(sized(600), "image/jpeg")).status).not.toBe(201);
    const [{ path }] = (await (w.env.DB_IDX_00 as D1Database).prepare("SELECT path FROM photos_replica WHERE asset_id = ?").bind(first).all<{ path: string }>()).results as [{ path: string }];
    for (let i = 0; i < 2; i++) expect((await w.internal(`${at}?path=${encodeURIComponent(path)}&size=${i ? 0 : file.length}`, { method: "DELETE" })).status).toBe(200);
    expect(w.s3.objects.size).toBe(0);
    expect((await w.upload(sized(600), "image/jpeg")).status).toBe(201);
    expect((await w.internal(at, { method: "DELETE" })).status).toBe(400);
    // Another workspace, or anyone but photos-worker, whatever they say they are.
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const other = (await w.control.prepare("SELECT id FROM photos_tenant WHERE id <> ?").bind(w.tenantId).first<{ id: string }>())!.id;
    const [key] = [...w.s3.objects.keys()];
    const theirs = `/v1/internal/tenants/${other}/connections/${con.id}/objects?path=${encodeURIComponent(key!)}`;
    expect(await errorCode(await w.internal(theirs, { method: "DELETE" }))).toEqual([404, "not_found"]);
    for (const headers of [{ "x-internal-actor": "" }, { "x-internal-actor": "api-edge" }, { "x-internal-actor": "", "x-actor-subject-id": "usr_owner", "x-actor-subject-type": "user" }]) {
      expect((await w.internal(`${at}?path=${encodeURIComponent(key!)}`, { method: "DELETE", headers })).status).toBeGreaterThanOrEqual(400);
    }
    expect([...w.s3.objects.keys()]).toEqual([key]);
    await w.control.prepare("UPDATE storage_connection SET mode = 'ro'").run();
    expect(await errorCode(await w.internal(`${at}?path=x`, { method: "DELETE" }))).toEqual([409, "connection_read_only"]);
  });
});

describe("where a photo is kept", () => {
  it("is said to the people of its library, copy by copy, and to nobody else", async () => {
    const w = await world();
    const file = photo();
    const a = await w.add(file, "image/jpeg");
    await w.run();
    const replicas = async (actor?: string) => (await w.json<PhotoAssetDetail>(`/assets/${a}`, actor ? { actor } : {})).details.replicas;
    const [con] = (await w.control.prepare("SELECT id FROM storage_connection").all<{ id: string }>()).results as [{ id: string }];
    // The original only: its thumbnail and preview are files of ours.
    expect(await replicas()).toEqual([{ connectionId: con.id, state: "ok", verifiedAt: expect.stringMatching(/Z$/), sizeBytes: file.length }]);
    const album = await w.post<PhotoAlbum>("/albums", { name: "A", assetIds: [a] });
    await w.json(`/albums/${album.id}/members/${BEN}`, { method: "PUT", body: JSON.stringify({ role: "viewer" }) });
    expect(await replicas(BEN)).toBeNull();
    await w.share(CY, "viewer");
    expect(await replicas(CY)).toHaveLength(1);
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_replica SET state = 'missing', verified_at = NULL WHERE asset_id = ?").bind(a).run();
    expect(await replicas()).toEqual([{ connectionId: con.id, state: "missing", verifiedAt: null, sizeBytes: file.length }]);
  });
});

describe("another file for a photo", () => {
  const put = (w: Awaited<ReturnType<typeof world>>, id: string, file: Uint8Array, type = "image/jpeg", actor?: string) => w.photos(`/assets/${id}/original`, { method: "PUT", body: file as never, headers: { "content-type": type }, ...(actor ? { actor } : {}) });

  it("takes the original's place: same photo, same album, new pictures, old files gone", async () => {
    const w = await world();
    const [a, other] = [await w.addPhoto(), await w.addPhoto()];
    await w.run();
    const album = await w.post<PhotoAlbum>("/albums", { name: "A", assetIds: [a] });
    const edited = photo({ at: "2023:06:01 10:00:00", make: "Editor" });
    const count = w.s3.objects.size;
    const res = await put(w, a, edited);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: UploadedAsset }).data).toMatchObject({ duplicate: false, asset: { id: a, sizeBytes: edited.length, thumbnail: "pending" } });
    expect(await w.run()).toEqual([]);
    await w.settled();
    expect(await w.detail(a)).toMatchObject({ takenAt: "2023-06-01T10:00:00.000Z", thumbnail: "ready", details: { make: "Editor" } });
    expect(new Uint8Array(await (await w.photos(`/assets/${a}/original`)).arrayBuffer())).toEqual(edited);
    expect((await w.json<PhotoAsset[]>(`/albums/${album.id}/assets`)).map((x) => x.id)).toEqual([a]);
    await w.keepers.ring();
    // One more than before: the old file, in the trash.
    const trash = [...w.s3.objects.keys()].filter((k) => k.includes("/.photos/trash/"));
    expect([trash.length, w.s3.objects.size]).toEqual([1, count + 1]);
    expect(await w.months()).toEqual({ "2023-05": 1, "2023-06": 1 });

    expect(((await (await put(w, a, edited)).json()) as { data: UploadedAsset }).data.duplicate).toBe(true);
    expect(await errorCode(await put(w, other, edited))).toEqual([409, "conflict"]);
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_asset SET pipeline_state = 'running' WHERE id = ?").bind(other).run();
    expect(await errorCode(await put(w, other, photo()))).toEqual([409, "conflict"]);
    expect(await errorCode(await put(w, a, movie(), "video/mp4"))).toEqual([415, "unsupported_media_type"]);
    expect(await errorCode(await put(w, a, photo(), "image/jpeg", BEN))).toEqual([404, "asset_not_found"]);
  });

  it("given twice at once, takes one and refuses the other, and leaves no file behind", async () => {
    const w = await world();
    const a = await w.addPhoto();
    await w.run();
    const count = w.s3.objects.size;
    // Both have read the photo and written their file before either changes a row.
    const db = w.env.DB_IDX_00 as D1Database;
    const batch = db.batch.bind(db);
    let waiting: (() => void)[] | null = [];
    db.batch = (async (stmts: D1PreparedStatement[]) => {
      if (waiting) {
        await new Promise<void>((go) => {
          waiting!.push(go);
          if (waiting!.length === 2) {
            const all = waiting!;
            waiting = null;
            all.forEach((f) => f());
          }
        });
      }
      return batch(stmts);
    }) as never;
    const files = [photo({ make: "One" }), photo({ make: "Two" })];
    const res = await Promise.all(files.map((f) => put(w, a, f)));
    db.batch = batch;
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = res.findIndex((r) => r.status === 200);
    expect(await errorCode(res[1 - won]!)).toEqual([409, "conflict"]);
    expect(await w.run()).toEqual([]);
    await w.settled();
    expect(await w.detail(a)).toMatchObject({ details: { make: ["One", "Two"][won] } });
    expect(new Uint8Array(await (await w.photos(`/assets/${a}/original`)).arrayBuffer())).toEqual(files[won]);
    // The file it had is in the trash of its storage; the one that lost left nothing.
    expect([w.s3.objects.size, await w.rows("photos_file_delete"), await w.rows("photos_trash_file")]).toEqual([count + 1, 0, 1]);
    const holding = (f: Uint8Array) => [...w.s3.objects.values()].filter((o) => Buffer.compare(Buffer.from(o.body), Buffer.from(f)) === 0).length;
    expect([holding(files[won]!), holding(files[1 - won]!)]).toEqual([1, 0]);
  });

  it("is refused, and leaves no file, when the photo is trashed or taken up by the pipeline while the file is on its way", async () => {
    const w = await world();
    const a = await w.addPhoto();
    await w.run();
    const db = w.env.DB_IDX_00 as D1Database;
    const count = w.s3.objects.size;
    const batch = db.batch.bind(db);
    for (const change of ["trashed_at = 1700000000000", "pipeline_state = 'running'"]) {
      db.batch = (async (stmts: D1PreparedStatement[]) => {
        db.batch = batch;
        await db.prepare(`UPDATE photos_asset SET ${change} WHERE id = ?`).bind(a).run();
        return batch(stmts);
      }) as never;
      expect(await errorCode(await put(w, a, photo()))).toEqual([409, "conflict"]);
      await w.settled();
      expect([w.s3.objects.size, await w.rows("photos_file_delete")]).toEqual([count, 0]);
      await db.prepare("UPDATE photos_asset SET trashed_at = NULL WHERE id = ?").bind(a).run();
    }
  });

  it("lets go of all that was known only from the old file: its text, place, camera and pictures", async () => {
    const w = await world();
    const now = Date.now();
    // A library whose photos a model reads.
    await w.control.prepare("INSERT INTO photos_ai_connection (id, tenant_id, provider, integration_ref, label, endpoint, created_by, created_at, updated_at) VALUES ('aic_1', ?, 'openai-compatible', 'r', 'M', 'https://m.test', 'usr_owner', 1, 1)").bind(w.tenantId).run();
    await w.control.prepare("UPDATE photos_library SET ai_optin = ? WHERE id = ?").bind(JSON.stringify({ optedIn: true, routes: { ocr: ["aic_1"] }, consents: { aic_1: { sendsTo: "m.test", by: "usr_owner", at: "" } } }), w.libraryId).run();
    w.env.AI_RUNNER = { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json({ data: { ok: true } }) }) };
    const a = await w.addPhoto({ make: "Secretcam" });
    await w.run();
    await w.update([a], { title: "Contract" });
    const db = w.env.DB_IDX_00 as D1Database;
    // As the file itself would have said it.
    await db.prepare("UPDATE photos_asset SET geo_lat = 27.7, geo_lon = 85.3 WHERE id = ?").bind(a).run();
    await db.prepare("INSERT INTO photos_asset_place (asset_id, tenant_id, library_id, city, country) VALUES (?, ?, ?, 'Kathmandu', 'NP')").bind(a, w.tenantId, w.libraryId).run();
    const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
    const ai = aiResults(w.env as never, ctx);
    await ai.run([...ai.saveStatements({ libraryId: w.libraryId, assetId: a, task: "ocr", modelId: "m", connectionId: "aic_1", body: "account 4711", tags: [] }, now), db.prepare("UPDATE photos_ai_job SET state = 'done', model_id = 'm'")]);
    const jobs = async () => (await db.prepare("SELECT task, state FROM photos_ai_job").all()).results;
    expect(await jobs()).toEqual([{ task: "ocr", state: "done" }]);

    expect((await put(w, a, photo({ make: "" }))).status).toBe(200);
    // At once, before anything is made of the new file.
    for (const t of ["photos_ai_result", "photos_ai_text", "photos_ai_job", "photos_asset_place"]) expect([t, await w.rows(t)]).toEqual([t, 0]);
    expect(await w.detail(a)).toMatchObject({ thumbnail: "pending", details: { title: "Contract", place: null } });
    expect(JSON.stringify(await w.detail(a))).not.toContain("Secretcam");
    for (const part of ["thumbnail", "preview"]) expect(await w.code(`/assets/${a}/${part}`)).toEqual([404, "not_ready"]);
    await expect(previewJpeg(w.env as never, ctx, a, 100, "r")).rejects.toBeInstanceOf(NoPreview);

    // No picture can be made of the new one: the old one does not come back for it.
    w.trouble.images = new MediaRefusal(9523);
    expect(await w.run()).toHaveLength(1);
    const picture = async (part: string) => (await w.photos(`/assets/${a}/${part}`)).text();
    for (const part of ["thumbnail", "preview"]) expect(await picture(part)).not.toMatch(/^webp /);
    w.trouble.images = undefined;
    await w.post("/jobs:retry", { assetIds: [a] });
    expect(await w.run()).toEqual([]);
    expect(await w.detail(a)).toMatchObject({ thumbnail: "ready", details: { title: "Contract", place: null } });
    expect(await picture("thumbnail")).toMatch(/^webp /);
    // And the model is asked about the new file.
    expect(await jobs()).toEqual([{ task: "ocr", state: "queued" }]);
  });

  it("whose picture cannot be made takes the old pictures off the storage too", async () => {
    const w = await world();
    const a = await w.addPhoto();
    await w.run();
    const made = () => [...w.s3.objects.keys()].filter((k) => k.includes(".photos/"));
    expect(made()).toHaveLength(2);
    await put(w, a, photo());
    w.trouble.images = new MediaRefusal(9412);
    expect(await w.run()).toEqual([]);
    expect((await w.detail(a)).thumbnail).toBe("icon");
    await sweepTrash(w.env as never);
    await w.settled();
    expect(made()).toEqual([]);
  });
});

/** What an unzip program would find, checked as one checks it. */
function unzip(b: Uint8Array): Record<string, Uint8Array> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const end = b.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const out: Record<string, Uint8Array> = {};
  let at = v.getUint32(end + 16, true);
  for (let i = 0; i < v.getUint16(end + 10, true); i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const [method, crc, size, nameLength, start] = [v.getUint16(at + 10, true), v.getUint32(at + 16, true), v.getUint32(at + 20, true), v.getUint16(at + 28, true), v.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(b.subarray(at + 46, at + 46 + nameLength));
    expect(v.getUint32(start, true)).toBe(0x04034b50);
    const raw = b.subarray(start + 30 + nameLength, start + 30 + nameLength + size);
    out[name] = method === 0 ? raw : inflateRawSync(raw);
    expect(crc32(out[name])).toBe(crc);
    at += 46 + nameLength;
  }
  expect(at).toBe(end);
  return out;
}

describe("downloads", () => {
  it("sends originals as a ZIP that opens, each name once, and lists a file it could not read", async () => {
    const w = await world();
    const clip = await w.add(movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1) }), "video/quicktime");
    const files = [photo(), photo(), photo()];
    const name = { "x-pixelroll-filename": encodeURIComponent("Fête.jpg") };
    const ids = [await w.add(files[0]!, "image/jpeg", { ...name, "x-pixelroll-live-video": clip }), await w.add(files[1]!, "image/jpeg", name), await w.add(files[2]!, "image/jpeg", { "x-pixelroll-filename": "gone.jpg" })];
    const bens = await w.photos(`/libraries/${await w.libraryOf(BEN)}/assets`, { method: "POST", body: photo() as never, headers: { "content-type": "image/jpeg" }, actor: BEN });
    const notMine = ((await bens.json()) as { data: UploadedAsset }).data.asset.id;
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_replica SET path = 'nowhere' WHERE asset_id = ?").bind(ids[2]).run();
    const plan = await w.post<DownloadPlan>("/downloads:plan", { assetIds: [...ids, notMine] });
    expect(plan.archives).toEqual([{ count: 3, sizeBytes: expect.any(Number), assetIds: ids }]);
    const res = await w.photos("/downloads:archive", { method: "POST", body: JSON.stringify({ assetIds: [...ids, notMine], name: "../My: trip" }) });
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="..My trip.zip"');
    const zip = unzip(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(zip)).toEqual(["Fête.jpg", "Fête.mov", "Fête (2).jpg", "Files that could not be read.txt"]);
    expect(zip["Fête.jpg"]).toEqual(files[0]);
    expect(zip["Fête (2).jpg"]).toEqual(files[1]);
    expect(new TextDecoder().decode(zip["Files that could not be read.txt"])).toBe("gone.jpg\r\n");
    expect(await w.code("/downloads:archive", "POST", { assetIds: [notMine] })).toEqual([404, "asset_not_found"]);
    expect(await w.code("/downloads:plan", "POST", {})).toEqual([400, "validation_failed"]);
  });

  it("splits what one archive cannot hold", async () => {
    const w = await world();
    const ids = [await w.addPhoto({ at: "2023:05:03 00:00:00" }), await w.addPhoto({ at: "2023:05:02 00:00:00" }), await w.addPhoto({ at: "2023:05:01 00:00:00" })];
    await w.run();
    const album = await w.post<PhotoAlbum>("/albums", { name: "Big", assetIds: ids });
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_asset SET size_bytes = 900000000").run();
    expect((await w.post<DownloadPlan>("/downloads:plan", { albumId: album.id })).archives.map((a) => a.assetIds)).toEqual([[ids[0], ids[1]], [ids[2]]]);
    expect(await w.code("/downloads:archive", "POST", { assetIds: ids })).toEqual([413, "payload_too_large"]);
    expect(await w.code("/downloads:plan", "POST", { albumId: album.id }, BEN)).toEqual([404, "not_found"]);
  });

  it("gives a link's visitor all of it only where downloads and details are allowed", async () => {
    const w = await world();
    const [a, b] = [await w.addPhoto({}, { "x-pixelroll-filename": "one.jpg" }), await w.addPhoto({}, { "x-pixelroll-filename": "two.jpg" })];
    await w.run();
    const album = await w.post<PhotoAlbum>("/albums", { name: "Trip", assetIds: [a, b] });
    const link = await w.post<SharedLink>("/shared-links", { albumId: album.id, showMetadata: true, allowDownload: true, password: "opensesame" });
    const visit = (rest: string) => route(new Request(`https://p/v1/public/photos/shares/${link.key}${rest}`), w.env as never);
    for (const rest of ["/archives", "/archives/1"]) expect(await errorCode(await visit(rest))).toEqual([401, "share_password_required"]);
    await w.patch(`/shared-links/${link.id}`, { password: null });
    expect(((await (await visit("/archives")).json()) as { data: unknown }).data).toEqual([{ count: 2, sizeBytes: expect.any(Number) }]);
    const res = await visit("/archives/1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Trip.zip"');
    expect(Object.keys(unzip(new Uint8Array(await res.arrayBuffer()))).sort()).toEqual(["one.jpg", "two.jpg"]);
    expect(await errorCode(await visit("/archives/2"))).toEqual([404, "not_found"]);
    // Hiding the details ends the archives with the downloads: each file in one says where it was taken.
    await w.patch(`/shared-links/${link.id}`, { showMetadata: false });
    for (const rest of ["/archives", "/archives/1"]) expect(await errorCode(await visit(rest))).toEqual([403, "share_forbidden"]);
    await w.patch(`/shared-links/${link.id}`, { showMetadata: true, allowDownload: false });
    for (const rest of ["/archives", "/archives/1"]) expect(await errorCode(await visit(rest))).toEqual([403, "share_forbidden"]);
  });

  it("stops reading from storage when the person stops the download", async () => {
    const { zipStream } = await import("@photos-worker/zip");
    let stopped = false;
    const endless = () => new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(new Uint8Array(1000)), cancel: () => void (stopped = true) });
    const reader = zipStream([{ name: "a.jpg", at: 0, open: async () => endless() }]).getReader();
    for (let i = 0; i < 5; i++) await reader.read();
    await reader.cancel();
    expect(stopped).toBe(true);
  });

  it("knows CRC-32, whole or in pieces, and names alike in all but case", () => {
    const text = new TextEncoder().encode("123456789");
    expect(crc32(text)).toBe(0xcbf43926);
    for (let i = 0; i <= 9; i++) expect(crc32(text.subarray(i), crc32(text.subarray(0, i)))).toBe(0xcbf43926);
    expect(eachOnce(["a.jpg", "A.JPG", "a (2).jpg", "b", ".x"])).toEqual(["a.jpg", "A (2).JPG", "a (2) (2).jpg", "b", ".x"]);
    expect(bytes("x")).toHaveLength(1);
  });
});

import { fromImmichId } from "@saas/contracts/immich-ids";
import { bytes, jpeg, movie, sof, xmpSegment } from "../../media/src/build";
import { restoreGlobals } from "./hub-world";
import { ANN, BEN, immichWorld, OWNER, uuidOf, type ImmichWorld } from "./immich-world";

// PXK-7 and PXK-8: search, the map, the timeline, the trash, downloads,
// folders, changes, and what an admin sees. Immich's own suite checks that they
// find the right photos; here is that they never find anyone else's.

afterEach(restoreGlobals);

type Msg = { message: string };
type Found = { assets: { items: { id: string }[]; nextPage: string | null } };
const post = (body: unknown) => ({ method: "POST", body });
const put = (body: unknown) => ({ method: "PUT", body });
const ast = (id: string) => fromImmichId(id, "ast")!;

async function home() {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer("home");
  const tokens = { owner: await w.signIn(OWNER, server, "home"), ann: await w.signIn(ANN, server, "home"), ben: await w.signIn(BEN, server, "home") };
  const as = (token: string | null) => <T = Record<string, unknown>>(path: string, init?: Parameters<ImmichWorld["app"]>[3]) => w.app<T>("home", token, path, init);
  const change = (user: string, id: string, what: object) => w.native(user, "/assets:update", { method: "POST", body: JSON.stringify({ assetIds: [ast(id)], ...what }) });
  const search = async (who: ReturnType<typeof as>, body: object = {}) => (await who<Found>("/search/metadata", post(body))).body.assets.items.map((a) => a.id);
  return { w, server, tokens, owner: as(tokens.owner), ann: as(tokens.ann), ben: as(tokens.ben), nobody: as(null), change, search };
}

describe("search", () => {
  it("finds only one's own, however it is asked, and what an album shares", async () => {
    const { w, owner, ann, ben, tokens, search, change } = await home();
    const [mine, hers] = [await w.backUp("home", tokens.owner, { filename: "kathmandu.jpg" }), await w.backUp("home", tokens.ann, { filename: "kathmandu-2.jpg" })];
    await change(OWNER, mine, { place: { lat: 27.7172, lon: 85.324 }, favourite: true });
    const checksum = (await owner<{ checksum: string }>(`/assets/${mine}`)).body.checksum;
    for (const q of [{}, { originalFileName: "kathmandu" }, { country: "Nepal" }, { country: "Nepal", isFavorite: true }]) {
      expect(await search(owner, q)).toEqual([mine]);
      expect(await search(ann, q)).toEqual("country" in q ? [] : [hers]);
    }
    for (const q of [{ id: mine }, { checksum }, { withDeleted: true, id: mine }]) expect(await search(ann, q)).toEqual([]);
    expect((await ann("/search/suggestions?type=country")).body).toEqual([]);
    expect((await owner("/search/suggestions?type=country&includeNull=true")).body).toEqual(["Nepal", null]);
    for (const path of ["/map/markers", "/map/markers?withPartners=true&withSharedAlbums=true", "/search/cities"]) {
      expect((await ann<unknown[]>(path)).body).toEqual([]);
      expect((await owner<{ id: string }[]>(path)).body.map((x) => x.id)).toEqual([mine]);
    }
    expect((await ann("/search/statistics", post({}))).body).toEqual({ total: 1 });
    expect((await ann<{ id: string }[]>("/search/random", post({ size: 9 }))).body.map((x) => x.id)).toEqual([hers]);
    expect((await ann<{ id: string }[]>("/search/large-assets?size=9", { method: "POST" })).body.map((x) => x.id)).toEqual([hers]);

    const album = (await owner<{ id: string }>("/albums", post({ albumName: "Trek", assetIds: [mine], albumUsers: [{ userId: uuidOf(ANN), role: "viewer" }] }))).body.id;
    expect(await search(ann, { albumIds: [album] })).toEqual([mine]);
    // Whether it is its owner's favourite is not hers to find out.
    expect(await search(ann, { albumIds: [album], isFavorite: true })).toEqual([]);
    expect((await ann<{ id: string[] }>(`/timeline/bucket?albumId=${album}&timeBucket=2023-05-01`)).body).toMatchObject({ id: [mine], isFavorite: [false] });
    for (const r of [await ben<Msg>("/search/metadata", post({ albumIds: [album] })), await ben<Msg>(`/albums/${album}/map-markers`)]) expect([r.status, r.body.message]).toEqual([400, "Not found or no album.read access"]);
    expect((await ben(`/timeline/buckets?albumId=${album}`)).status).toBeGreaterThanOrEqual(400);
  });

  it("is off by meaning, and says when it cannot do what it is asked", async () => {
    const { owner, search } = await home();
    expect((await owner<Msg>("/search/smart", post({ query: "a dog" }))).body.message).toBe("Smart search is not enabled");
    expect(await search(owner, { personIds: ["11111111-1111-4111-8111-111111111111"] })).toEqual([]);
    expect((await owner("/search/metadata", post({ size: 5000 }))).status).toBe(400);
    expect((await owner<Msg>("/search/metadata", post({ filter: { hasPeople: { eq: true } } }))).body.message).toMatch(/cannot search by this yet/);
  });

  it("reads the newer filter, and pages through it", async () => {
    const { w, owner, tokens } = await home();
    const all = [];
    for (let i = 0; i < 3; i++) all.push(await w.backUp("home", tokens.owner));
    const got: string[] = [];
    let cursor: string | null | undefined;
    do {
      const r = (await owner<{ assets: { items: { id: string }[]; nextCursor: string | null } }>("/search/metadata", post({ filter: { type: { eq: "IMAGE" }, takenAt: { gte: "2023-05-01T00:00:00.000Z" } }, size: 2, ...(cursor ? { cursor } : {}) }))).body.assets;
      got.push(...r.items.map((a) => a.id));
      cursor = r.nextCursor;
    } while (cursor);
    expect(got.sort()).toEqual(all.sort());
  });
});

describe("live photos", () => {
  it("play whether their video is a file or a part of one, and only for who may see them", async () => {
    const { w, owner, ann, tokens } = await home();
    const clip = movie();
    const id = await w.backUp("home", tokens.owner, { filename: "PXL.MP.jpg" }, bytes(jpeg(xmpSegment(`<x GCamera:MicroVideoOffset="${clip.length}">`), sof(4000, 3000)), clip));
    // As an iPhone does it: the video first, then the still that names it.
    const f = new FormData();
    for (const [k, v] of Object.entries({ deviceAssetId: "v", deviceId: "iphone", fileCreatedAt: "2023-05-01T10:00:00.000Z", fileModifiedAt: "2023-05-01T10:00:00.000Z" })) f.set(k, v);
    f.set("assetData", new File([movie({ created: Date.UTC(2023, 4, 1, 10) }) as never], "IMG_1.MOV", { type: "video/quicktime" }));
    const video = (await owner<{ id: string }>("/assets", { method: "POST", body: f })).body.id;
    const still = await w.backUp("home", tokens.owner, { livePhotoVideoId: video });
    await w.run();
    expect((await owner(`/assets/${still}`)).body).toMatchObject({ livePhotoVideoId: video });
    const inside = (await owner<{ livePhotoVideoId: string }>(`/assets/${id}`)).body.livePhotoVideoId;
    expect(inside).not.toBe(id);
    const part = await owner(`/assets/${inside}/video/playback`, { headers: { range: "bytes=4-7" } });
    expect([part.status, part.res.headers.get("content-range")]).toEqual([206, `bytes 4-7/${clip.length}`]);
    for (const v of [inside, video]) expect((await ann(`/assets/${v}/video/playback`)).status).toBe(400);
    // The same trick with a photo that has no video in it finds nothing.
    const plain = await w.backUp("home", tokens.owner);
    expect((await owner(`/assets/8${plain.slice(1)}/video/playback`)).status).toBe(400);
    // A video of someone else's cannot be made part of one's own photo.
    await expect(w.backUp("home", tokens.ann, { livePhotoVideoId: video })).rejects.toThrow(/upload: 400/);
  });
});

describe("locked photos", () => {
  it("are in no answer to the app at all", async () => {
    const { w, owner, tokens, change, search } = await home();
    const [open, secret] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.owner)];
    await change(OWNER, secret, { place: { lat: 27.7172, lon: 85.324 } });
    await change(OWNER, secret, { visibility: "locked" });
    for (const path of ["", "/thumbnail", "/original", "/video/playback"]) expect((await owner(`/assets/${secret}${path}`)).status).toBe(400);
    for (const q of [{}, { withDeleted: true }, { id: secret }]) expect(await search(owner, q)).not.toContain(secret);
    expect((await owner("/assets/statistics")).body).toMatchObject({ total: 1 });
    expect((await owner<unknown[]>("/map/markers?isArchived=true")).body).toEqual([]);
    expect((await owner<{ id: string[] }>("/timeline/bucket?timeBucket=2023-05-01")).body.id).toEqual([open]);
    expect((await owner("/download/info", post({ assetIds: [secret] }))).status).toBe(400);
    for (const r of [await owner("/search/metadata", post({ visibility: "locked" })), await owner("/timeline/buckets?visibility=locked"), await owner("/map/markers?visibility=locked"), await owner("/assets/statistics?visibility=locked")]) expect(r.status).toBe(403);
    expect((await owner(`/assets/${open}`, put({ visibility: "locked" }))).status).toBe(400);
    expect((await owner(`/assets/${secret}`, put({ visibility: "timeline" }))).status).toBe(400);
  });
});

describe("changing photos", () => {
  it("is for who may, and for all of them or none", async () => {
    const { w, owner, ann, tokens } = await home();
    const [a, b] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.owner)];
    const hers = await w.backUp("home", tokens.ann);
    await owner("/albums", post({ albumName: "x", assetIds: [a], albumUsers: [{ userId: uuidOf(ANN), role: "editor" }] }));
    expect((await ann<Msg>(`/assets/${a}`, put({ isFavorite: true }))).body.message).toBe("Not found or no asset.update access");
    expect((await ann<Msg>("/assets", put({ ids: [hers, a], isFavorite: true }))).body.message).toBe("Not found or no asset.update access");
    expect((await ann(`/assets/${hers}`)).body).toMatchObject({ isFavorite: false });
    expect((await owner("/assets", put({ ids: [a, b], isFavorite: true, visibility: "archive", description: "Trek", rating: 4 }))).status).toBe(204);
    expect((await owner(`/assets/${b}`)).body).toMatchObject({ isFavorite: true, isArchived: true, exifInfo: { description: "Trek", rating: 4 } });
    const moved = await owner(`/assets/${b}`, put({ dateTimeOriginal: "2023-11-19T18:11:00.000-07:00", latitude: 27.7172, longitude: 85.324 }));
    expect(moved.body).toMatchObject({ fileCreatedAt: "2023-11-20T01:11:00.000Z", localDateTime: "2023-11-19T18:11:00.000Z", exifInfo: { timeZone: "UTC-7", country: "Nepal", latitude: 27.7172 } });
    await owner("/assets", put({ ids: [b], dateTimeRelative: 60, timeZone: "Asia/Kathmandu" }));
    expect((await owner(`/assets/${b}`)).body).toMatchObject({ fileCreatedAt: "2023-11-20T02:11:00.000Z", localDateTime: "2023-11-20T07:56:00.000Z", exifInfo: { timeZone: "UTC+5:45" } });
    expect((await owner(`/assets/${b}`, put({ latitude: 1 }))).status).toBe(400);
  });
});

describe("the trash and downloads", () => {
  it("each empties and restores their own", async () => {
    const { w, owner, ann, tokens } = await home();
    const [mine, hers] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.ann)];
    await owner("/assets", { method: "DELETE", body: { ids: [mine] } });
    await ann("/assets", { method: "DELETE", body: { ids: [hers] } });
    expect((await ann<Msg>("/trash/restore/assets", post({ ids: [mine] }))).body.message).toBe("Not found or no asset.delete access");
    expect((await ann("/trash/empty", { method: "POST" })).body).toEqual({ count: 1 });
    expect((await ann(`/assets/${hers}`)).status).toBe(400);
    expect((await owner(`/assets/${mine}`)).body).toMatchObject({ isTrashed: true });
    expect((await owner<{ id: string[] }>("/timeline/bucket?isTrashed=true&timeBucket=2023-05-01")).body.id).toEqual([mine]);
    expect((await owner("/trash/restore", { method: "POST" })).body).toEqual({ count: 1 });
    expect((await owner(`/assets/${mine}`)).body).toMatchObject({ isTrashed: false });
  });

  it("downloads what one may see, and what a link allows", async () => {
    const { w, owner, ann, nobody, tokens } = await home();
    const [a, b] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.owner)];
    const plan = await owner<{ totalSize: number; archives: { assetIds: string[] }[] }>("/download/info", post({ assetIds: [a, b] }));
    expect([plan.status, plan.body.archives]).toMatchObject([201, [{ assetIds: [a, b] }]]);
    const zip = await owner("/download/archive", post({ assetIds: [a, b] }));
    expect([zip.status, (await zip.res.arrayBuffer()).byteLength > plan.body.totalSize]).toEqual([200, true]);
    for (const path of ["/download/info", "/download/archive"]) expect((await ann<Msg>(path, post({ assetIds: [a] }))).body.message).toBe("Not found or no asset.download access");
    expect((await ann("/download/info", post({ userId: uuidOf(OWNER) }))).status).toBe(400);

    const make = async (over: object) => (await owner<{ key: string }>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [a], ...over }))).body.key;
    const [may, not] = [await make({}), await make({ showMetadata: false })];
    const shared = (await nobody<{ archives: { assetIds: string[] }[] }>(`/download/info?key=${may}`, post({ assetIds: [a, b] }))).body.archives;
    expect(shared).toMatchObject([{ assetIds: [a] }]);
    expect((await nobody(`/download/archive?key=${may}`, post({ assetIds: [a] }))).status).toBe(200);
    expect((await nobody(`/download/archive?key=${may}`, post({ assetIds: [a, b] }))).status).toBe(400);
    for (const path of [`/download/info?key=${not}`, `/download/archive?key=${not}`]) expect((await nobody(path, post({ assetIds: [a] }))).status).toBe(403);
    expect((await nobody(`/assets/${a}/original?key=${not}`)).status).toBe(403);
  });

  it("shows the folders of one's own libraries", async () => {
    const { w, owner, ann, tokens } = await home();
    const mine = await w.backUp("home", tokens.owner);
    const [path] = (await owner<string[]>("/view/folder/unique-paths")).body;
    expect((await owner<{ id: string }[]>(`/view/folder?path=${encodeURIComponent(`/${path}/`)}`)).body.map((a) => a.id)).toEqual([mine]);
    expect((await ann<unknown[]>("/view/folder/unique-paths")).body).toEqual([]);
    expect((await ann<unknown[]>(`/view/folder?path=${encodeURIComponent(path!)}`)).body).toEqual([]);
  });
});

describe("a partner's photos", () => {
  it("are in the timeline once they are a partner, and as long", async () => {
    const { w, owner, ann, tokens } = await home();
    const mine = await w.backUp("home", tokens.owner);
    const theirs = () => ann<{ id: string[] }>(`/timeline/bucket?userId=${uuidOf(OWNER)}&timeBucket=2023-05-01`);
    expect((await theirs()).status).toBeGreaterThanOrEqual(400);
    await owner("/partners", post({ sharedWithId: uuidOf(ANN) }));
    expect((await theirs()).body.id).toEqual([mine]);
    expect((await ann<{ id: string[] }>("/timeline/bucket?withPartners=true&timeBucket=2023-05-01")).body.id).toEqual([]);
    await ann(`/partners/${uuidOf(OWNER)}`, put({ inTimeline: true }));
    expect((await ann<{ id: string[] }>("/timeline/bucket?withPartners=true&timeBucket=2023-05-01")).body.id).toEqual([mine]);
    await owner(`/partners/${uuidOf(ANN)}`, { method: "DELETE" });
    expect((await theirs()).status).toBeGreaterThanOrEqual(400);
  });
});

describe("what an admin of a server sees", () => {
  it("is how much, on that server only, and never what", async () => {
    const w = await immichWorld();
    await w.connect();
    await w.letIn(ANN, OWNER, "viewer");
    const family = await w.createServer("family", { libraryIds: [await w.libraryOf(OWNER)] });
    const club = await w.createServer("club", { libraryIds: [await w.libraryOf(ANN)] });
    await w.platform(OWNER, `/${family.id}`, "PATCH", { members: [{ userId: OWNER, role: "admin" }, { userId: ANN, role: "user" }] });
    const [f, a] = [await w.signIn(OWNER, family, "family"), await w.signIn(ANN, club, "club")];
    await w.backUp("family", f);
    await w.backUp("club", a);
    const stats = await w.app<{ photos: number; usage: number; usageByUser: { userId: string; photos: number }[] }>("family", f, "/server/statistics");
    expect(stats.body).toMatchObject({ photos: 1, videos: 0 });
    expect(stats.body.usageByUser.find((x) => x.userId === uuidOf(OWNER))!.photos).toBe(1);
    expect((await w.app<Record<string, { jobCounts: { waiting: number } }>>("family", f, "/jobs")).body.metadataExtraction!.jobCounts.waiting).toBe(1);
    for (const path of ["/server/statistics", "/jobs", "/queues", "/queues/metadataExtraction/jobs"]) expect((await w.app("club", a, path)).status).toBe(403);
    expect((await w.app("family", f, "/jobs/metadataExtraction", put({ command: "pause" }))).status).toBe(400);
    // Only the gateway can ask this, and only about a server's libraries.
    expect((await w.photos("/server-usage", { actor: OWNER })).status).toBe(404);
  });

  it("storage is the sum of the connections, copies aside", async () => {
    const { w, owner } = await home();
    const db = w.env.DB_CONTROL as D1Database;
    await db.prepare("UPDATE storage_connection SET role = 'backup', quota_used = 5, quota_total = 9").run();
    await db.prepare("UPDATE storage_connection SET role = 'primary', quota_used = 1024, quota_total = 4096 WHERE id = (SELECT min(id) FROM storage_connection)").run();
    expect((await owner("/server/storage")).body).toEqual({ diskAvailable: "3.0 KiB", diskAvailableRaw: 3072, diskSize: "4.0 KiB", diskSizeRaw: 4096, diskUsagePercentage: 25, diskUse: "1.0 KiB", diskUseRaw: 1024 });
  });
});

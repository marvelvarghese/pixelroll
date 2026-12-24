import { createHash } from "node:crypto";
import type { PhotoActivity, PhotoAlbum, PhotoAsset, PhotoPartners, PhotosLibrary, SharedAsset, SharedLink, SharedTickets, SharedView, TimelineBucket } from "@saas/contracts/photos";
import { bytes, box, exifSegment, jpeg, movie, sof, u16, u32, xmpSegment, type Tags } from "../../media/src/build";
import { errorCode, ORG, OTHER_ORG, pass, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";
import { route } from "@photos-worker/router";
import { route as gateway } from "@immich-gateway-worker/router";

afterEach(restoreGlobals);

// usr_owner, usr_admin and usr_viewer are three people in one workspace.
const [ANA, BEN, CY] = ["usr_owner", "usr_admin", "usr_viewer"] as const;
let shot = 0;
const photo = (at = "2023:05:01 10:00:00") => jpeg(exifSegment({ 0x010f: { ascii: `Maker ${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: at }, 0x9011: { ascii: "+00:00" } } } }), sof(4000, 3000));

async function world() {
  const w = await photosWorld();
  await w.connect();
  const put = <T>(path: string, body: unknown, actor?: string) => w.json<T>(path, { method: "PUT", body: JSON.stringify(body), ...(actor ? { actor } : {}) });
  const code = async (path: string, method = "GET", body?: unknown, actor?: string) => errorCode(await w.photos(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(actor ? { actor } : {}) }));
  const ok = async (path: string, method: string, body?: unknown, actor?: string) => w.json(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(actor ? { actor } : {}) });
  const libraryOf = async (actor: string) => (await w.json<{ libraries: PhotosLibrary[] }>("/tenants/current", { actor })).libraries[0]!.id;
  /** Someone else's photo, in their own library. */
  const addAs = async (actor: string, file = photo()) => {
    const res = await w.photos(`/libraries/${await libraryOf(actor)}/assets`, { method: "POST", body: file as never, headers: { "content-type": "image/jpeg" }, actor });
    return ((await res.json()) as { data: { asset: PhotoAsset } }).data.asset.id;
  };
  const album = (assetIds: string[] = [], actor?: string) => w.post<PhotoAlbum>("/albums", { name: "Trip", assetIds }, actor);
  /** A visitor's request, as api-edge sends it on: no actor. */
  const visit = (key: string, rest = "", init: RequestInit = {}) => route(new Request(`https://p/v1/public/photos/shares/${key}${rest}`, init), w.env as never);
  const visitJson = async <T>(key: string, rest = "", init: RequestInit = {}) => ((await (await visit(key, rest, init)).json()) as { data: T }).data;
  return { ...w, put, code, ok, libraryOf, addAs, album, visit, visitJson };
}

describe("whose photos are whose", () => {
  it("gives each person a library of their own, once, and shows them no other", async () => {
    const w = await world();
    const mine = await w.add(photo(), "image/jpeg");
    const [first, second] = await Promise.all([w.libraryOf(BEN), w.libraryOf(BEN)]);
    expect(first).toBe(second);
    expect(first).not.toBe(w.libraryId);
    for (const path of [`/assets/${mine}`, `/assets/${mine}/original`, `/assets/${mine}/thumbnail`]) expect(await w.code(path, "GET", undefined, BEN)).toEqual([404, "asset_not_found"]);
    for (const path of ["buckets", "buckets/2023-05", "changes", "assets:view?ids=" + mine, "members"]) expect((await w.photos(`/libraries/${w.libraryId}/${path}`, { actor: BEN })).status).toBe(404);
    expect((await w.upload(photo(), "image/jpeg", {}, BEN)).status).toBe(404);
    expect((await w.json<TimelineBucket[]>("/timeline/buckets", { actor: BEN }))).toEqual([]);
    expect(await w.json("/jobs", { actor: BEN })).toMatchObject({ pipeline: { pending: 0 } });
    expect(await w.post("/jobs:retry", { assetIds: [mine] }, BEN)).toEqual({ started: 0, more: false });
  });

  it("lets a library's owner let others in, to look or to add, and out again", async () => {
    const w = await world();
    const mine = await w.add(photo(), "image/jpeg");
    await w.put(`/libraries/${w.libraryId}/members/${CY}`, { role: "viewer" });
    expect((await w.photos(`/assets/${mine}`, { actor: CY })).status).toBe(200);
    expect(await errorCode(await w.upload(photo(), "image/jpeg", {}, CY))).toEqual([403, "library_forbidden"]);
    expect(await w.code(`/libraries/${w.libraryId}/members/${BEN}`, "PUT", { role: "editor" }, CY)).toEqual([403, "library_forbidden"]);
    expect(await w.code(`/libraries/${w.libraryId}/members/usr_stranger`, "PUT", { role: "viewer" })).toEqual([404, "not_found"]);
    expect(await w.code(`/libraries/${w.libraryId}/members/${ANA}`, "PUT", { role: "viewer" })).toEqual([400, "validation_failed"]);
    await w.ok(`/libraries/${w.libraryId}/members/${CY}`, "DELETE", undefined, CY);
    expect((await w.photos(`/assets/${mine}`, { actor: CY })).status).toBe(404);
  });

  it("keeps someone who added photos before libraries were private in the library that has them, until its owner says otherwise", async () => {
    const w = await world();
    const [anas, bens] = [await w.add(photo(), "image/jpeg"), await w.add(photo(), "image/jpeg")];
    // As it was: one library, everyone's photos in it, and only its maker a member.
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_asset SET owner_id = ? WHERE id = ?").bind(BEN, bens).run();
    const months = async (actor: string) => (await w.json<TimelineBucket[]>("/timeline/buckets", { actor })).reduce((n, b) => n + b.count, 0);

    expect(await w.libraryOf(BEN)).toBe(w.libraryId);
    expect((await w.json<{ libraries: PhotosLibrary[] }>("/tenants/current", { actor: BEN })).libraries).toEqual([expect.objectContaining({ role: "editor" })]);
    expect(await months(BEN)).toBe(2);
    // Someone who had added nothing starts with nothing.
    expect(await w.libraryOf(CY)).not.toBe(w.libraryId);
    expect(await months(CY)).toBe(0);
    expect(await w.code(`/assets/${bens}`, "GET", undefined, CY)).toEqual([404, "asset_not_found"]);

    // Taken out, they are not let back in by coming again. What they own, they can still open.
    await w.ok(`/libraries/${w.libraryId}/members/${BEN}`, "DELETE");
    expect(await w.libraryOf(BEN)).not.toBe(w.libraryId);
    expect(await w.code(`/assets/${anas}`, "GET", undefined, BEN)).toEqual([404, "asset_not_found"]);
    expect((await w.photos(`/assets/${bens}/original`, { actor: BEN })).status).toBe(200);
    expect((await w.post<PhotoAsset[]>("/search", { leftBehind: true }, BEN)).map((a) => a.id)).toEqual([bens]);
    expect(await w.post<PhotoAsset[]>("/search", { leftBehind: true })).toEqual([]);
  });
});

describe("albums", () => {
  it("shares an album: a second person sees it and comments; a third sees nothing", async () => {
    const w = await world();
    const [a, b, secret] = [await w.add(photo("2023:05:01 10:00:00"), "image/jpeg"), await w.add(photo("2023:06:01 10:00:00"), "image/jpeg"), await w.add(photo(), "image/jpeg")];
    await w.run();
    const album = await w.album([a, b]);
    expect(album).toMatchObject({ role: "owner", shared: false, assetCount: 2, coverAssetId: b, from: "2023-05-01T10:00:00.000Z", to: "2023-06-01T10:00:00.000Z", members: [] });
    expect(await w.code(`/albums/${album.id}`, "GET", undefined, BEN)).toEqual([404, "not_found"]);

    await w.put(`/albums/${album.id}/members/${BEN}`, { role: "viewer" });
    expect(await w.json<PhotoAlbum[]>("/albums", { actor: BEN })).toEqual([expect.objectContaining({ id: album.id, role: "viewer", shared: true, ownerId: ANA })]);
    expect((await w.json<PhotoAsset[]>(`/albums/${album.id}/assets`, { actor: BEN })).map((x) => x.id)).toEqual([b, a]);
    expect((await w.photos(`/assets/${a}/thumbnail`, { actor: BEN })).status).toBe(200);
    expect(await w.code(`/assets/${secret}`, "GET", undefined, BEN)).toEqual([404, "asset_not_found"]);
    const said = await w.post<PhotoActivity>(`/albums/${album.id}/activities`, { kind: "comment", text: " Lovely! ", assetId: a }, BEN);
    expect(await w.json<PhotoActivity[]>(`/albums/${album.id}/activities`)).toEqual([expect.objectContaining({ id: said.id, userId: BEN, text: "Lovely!", assetId: a })]);

    for (const [path, method, body] of [[`/albums/${album.id}`, "GET"], [`/albums/${album.id}/assets`, "GET"], [`/albums/${album.id}/activities`, "GET"], [`/albums/${album.id}/activities`, "POST", { kind: "like" }]] as const) {
      expect((await w.code(path, method, body, CY))[0]).toBe(404);
    }
    expect((await w.photos(`/assets/${a}`, { actor: CY })).status).toBe(404);

    await w.ok(`/albums/${album.id}/members/${BEN}`, "DELETE");
    expect((await w.photos(`/assets/${a}`, { actor: BEN })).status).toBe(404);
  });

  it("holds each role to what it may do", async () => {
    const w = await world();
    const a = await w.add(photo(), "image/jpeg");
    const album = await w.album([a]);
    await w.put(`/albums/${album.id}/members/${BEN}`, { role: "editor" });
    await w.put(`/albums/${album.id}/members/${CY}`, { role: "viewer" });
    const bens = await w.addAs(BEN);
    for (const [path, method, body] of [
      [`/albums/${album.id}/assets`, "POST", { assetIds: [bens] }], [`/albums/${album.id}/assets:remove`, "POST", { assetIds: [a] }], [`/albums/${album.id}`, "PATCH", { name: "X" }], [`/albums/${album.id}`, "DELETE", undefined],
      [`/albums/${album.id}/members/${CY}`, "PUT", { role: "editor" }], [`/albums/${album.id}/members/${BEN}`, "DELETE", undefined],
    ] as const) expect(await w.code(path, method, body, CY)).toEqual([403, "album_forbidden"]);
    expect(await w.post(`/albums/${album.id}/assets`, { assetIds: [bens] }, BEN)).toEqual({ added: [bens], refused: [] });
    expect((await w.photos(`/assets/${bens}`)).status).toBe(200); // Ana sees what Ben added
    for (const [path, method, body] of [[`/albums/${album.id}`, "PATCH", { name: "X" }], [`/albums/${album.id}`, "DELETE", undefined], [`/albums/${album.id}/members/${CY}`, "PUT", { role: "editor" }], ["/shared-links", "POST", { albumId: album.id }]] as const) {
      expect(await w.code(path, method, body, BEN)).toEqual([403, "album_forbidden"]);
    }
    await w.ok(`/albums/${album.id}/members/${BEN}`, "DELETE", undefined, BEN); // leaving is one's own to do
    expect((await w.json<PhotoAlbum>(`/albums/${album.id}`)).members!.map((m) => m.userId)).toEqual([CY]);
    expect(await w.code(`/albums/${album.id}/members/usr_stranger`, "PUT", { role: "viewer" })).toEqual([404, "not_found"]);
  });

  it("never lets someone pass on what was only shown to them", async () => {
    const w = await world();
    const a = await w.add(photo(), "image/jpeg");
    const album = await w.album([a]);
    await w.put(`/albums/${album.id}/members/${BEN}`, { role: "editor" });
    const own = await w.album([a], BEN);
    expect(own).toMatchObject({ assetCount: 0 });
    expect(await w.post(`/albums/${own.id}/assets`, { assetIds: [a] }, BEN)).toEqual({ added: [], refused: [a] });
    expect(await w.code("/shared-links", "POST", { assetIds: [a] }, BEN)).toEqual([404, "asset_not_found"]);
  });

  it("shows no trashed or locked photo, not even as the cover", async () => {
    const w = await world();
    const [a, b] = [await w.add(photo("2023:05:01 10:00:00"), "image/jpeg"), await w.add(photo("2023:06:01 10:00:00"), "image/jpeg")];
    await w.run();
    const album = await w.album([a, b]);
    await w.ok(`/albums/${album.id}`, "PATCH", { coverAssetId: b, name: "Best", activity: false, order: "asc" });
    await w.put(`/albums/${album.id}/members/${BEN}`, { role: "viewer" });
    for (const [k, d] of Object.entries(w.env)) if (k.startsWith("DB_IDX")) await (d as D1Database).prepare("UPDATE photos_asset SET visibility = 'locked' WHERE id = ?").bind(b).run();
    expect(await w.json<PhotoAlbum>(`/albums/${album.id}`, { actor: BEN })).toMatchObject({ name: "Best", assetCount: 1, coverAssetId: a, activity: false, order: "asc" });
    expect((await w.json<PhotoAsset[]>(`/albums/${album.id}/assets`, { actor: BEN })).map((x) => x.id)).toEqual([a]);
    expect((await w.photos(`/assets/${b}`, { actor: BEN })).status).toBe(404);
    expect((await w.photos(`/assets/${b}`)).status).toBe(200);
    expect(await w.code(`/albums/${album.id}/activities`, "POST", { kind: "like" }, BEN)).toEqual([403, "album_forbidden"]);
  });

  it("keeps one like a person, and lets a comment go by its writer or the album's owner", async () => {
    const w = await world();
    const album = await w.album([await w.add(photo(), "image/jpeg")]);
    await w.put(`/albums/${album.id}/members/${BEN}`, { role: "viewer" });
    await w.put(`/albums/${album.id}/members/${CY}`, { role: "viewer" });
    const likes = await Promise.all([1, 2, 3].map(() => w.post<PhotoActivity>(`/albums/${album.id}/activities`, { kind: "like" }, BEN)));
    expect(new Set(likes.map((l) => l.id)).size).toBe(1);
    const c = await w.post<PhotoActivity>(`/albums/${album.id}/activities`, { kind: "comment", text: "Hi" }, BEN);
    expect(await w.json(`/albums/${album.id}/activities:count`)).toEqual({ likes: 1, comments: 1 });
    expect(await w.code(`/albums/${album.id}/activities/${c.id}`, "DELETE", undefined, CY)).toEqual([403, "album_forbidden"]);
    await w.ok(`/albums/${album.id}/activities/${c.id}`, "DELETE");
    for (const body of [{ kind: "comment", text: " " }, { kind: "comment", text: "x".repeat(2001) }, { kind: "wave" }]) expect(await w.code(`/albums/${album.id}/activities`, "POST", body, BEN)).toEqual([400, "validation_failed"]);
  });

  it("takes 500 photos at once in a few statements, and goes without taking its photos", async () => {
    const w = await world();
    const ids = await w.copies(await w.add(photo(), "image/jpeg"), 500);
    const album = await w.album(ids);
    expect(album.assetCount).toBe(500);
    const page = (await (await w.photos(`/albums/${album.id}/assets`)).json()) as { data: PhotoAsset[]; meta: { cursor: string } };
    const next = (await (await w.photos(`/albums/${album.id}/assets?cursor=${page.meta.cursor}`)).json()) as typeof page;
    const rest = (await (await w.photos(`/albums/${album.id}/assets?cursor=${next.meta.cursor}`)).json()) as { data: PhotoAsset[]; meta: { cursor: null } };
    expect([page.data.length, next.data.length, rest.data.length, rest.meta.cursor]).toEqual([200, 200, 100, null]);
    expect(new Set([...page.data, ...next.data, ...rest.data].map((a) => a.id)).size).toBe(500);
    await w.ok(`/albums/${album.id}`, "DELETE");
    expect(await w.code(`/albums/${album.id}`)).toEqual([404, "not_found"]);
    expect((await w.photos(`/assets/${ids[0]}`)).status).toBe(200);
  });
});

describe("partners", () => {
  it("shows a partner's timeline, among one's own only when wanted, and nothing they keep back", async () => {
    const w = await world();
    const mine = await w.add(photo("2023:05:01 10:00:00"), "image/jpeg", { "x-pixelroll-favourite": "true" });
    const archived = await w.add(photo("2023:05:02 10:00:00"), "image/jpeg");
    const bens = await w.addAs(BEN, photo("2023:05:03 10:00:00"));
    await w.run();
    for (const [k, d] of Object.entries(w.env)) if (k.startsWith("DB_IDX")) await (d as D1Database).prepare("UPDATE photos_asset SET visibility = 'archive' WHERE id = ?").bind(archived).run();
    expect(await w.code(`/timeline/buckets?owner=${ANA}`, "GET", undefined, BEN)).toEqual([404, "not_found"]);

    await w.put(`/partners/${BEN}`, {});
    expect(await w.json<PhotoPartners>("/partners", { actor: BEN })).toMatchObject({ sharedWith: [], sharedBy: [{ userId: ANA, inTimeline: false }] });
    const ids = async (q: string) => (await w.json<PhotoAsset[]>(`/timeline/buckets/2023-05${q}`, { actor: BEN })).map((a) => a.id);
    expect(await ids(`?owner=${ANA}`)).toEqual([mine]);
    expect(await ids("?partners=true")).toEqual([bens]);
    await w.ok(`/partners/${ANA}`, "PATCH", { inTimeline: true }, BEN);
    expect(await ids("?partners=true")).toEqual([bens, mine]);
    expect(await w.json("/timeline/buckets?partners=true", { actor: BEN })).toEqual([{ bucket: "2023-05", count: 2 }]);
    expect(await ids("")).toEqual([bens]);
    // Whether it is Ana's favourite is not Ben's to see.
    expect((await w.json<PhotoAsset[]>(`/timeline/buckets/2023-05?owner=${ANA}`, { actor: BEN }))[0]).toMatchObject({ favourite: false });
    expect(await w.code(`/timeline/buckets/2023-05?owner=${ANA}&favourite=true`, "GET", undefined, BEN)).toEqual([400, "validation_failed"]);
    expect(await ids(`?owner=${ANA}&visibility=archive`)).toEqual([]);
    expect((await w.photos(`/assets/${archived}`, { actor: BEN })).status).toBe(404);
    // It goes one way.
    expect((await w.photos(`/assets/${bens}`)).status).toBe(404);

    await w.ok(`/partners/${BEN}`, "DELETE");
    expect((await w.photos(`/assets/${mine}`, { actor: BEN })).status).toBe(404);
    expect(await w.code(`/partners/usr_stranger`, "PUT", {})).toEqual([404, "not_found"]);
    expect(await w.code(`/partners/${ANA}`, "PUT", {})).toEqual([400, "validation_failed"]);
  });
});

describe("shared links", () => {
  const link = (w: Awaited<ReturnType<typeof world>>, body: Record<string, unknown>, actor?: string) => w.post<SharedLink & { key: string }>("/shared-links", body, actor);

  it("opens an album without a login, shows only what it shares, and keeps the key to itself", async () => {
    const w = await world();
    const [a, other] = [await w.add(photo(), "image/jpeg", { "x-pixelroll-filename": "secret-name.jpg" }), await w.add(photo(), "image/jpeg")];
    await w.run();
    const album = await w.album([a]);
    const l = await link(w, { albumId: album.id, description: "For you" });
    expect(l.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await w.visitJson<SharedView>(l.key)).toEqual({ kind: "album", title: "Trip", description: "For you", assetCount: 1, coverAssetId: a, allowUpload: false, allowDownload: false, showMetadata: false, expiresAt: null });
    const shown = await w.visitJson<SharedAsset[]>(l.key, "/assets");
    expect(Object.keys(shown[0]!).sort()).toEqual(["durationMs", "height", "id", "kind", "motion", "playback", "thumbnail", "width"]);
    const thumb = await w.visit(l.key, `/assets/${a}/thumbnail`);
    expect([thumb.status, thumb.headers.get("referrer-policy"), thumb.headers.get("x-robots-tag"), thumb.headers.get("cache-control"), thumb.headers.get("x-pixelroll-replica")]).toEqual([200, "no-referrer", "noindex, nofollow", "private, max-age=600", null]);
    expect(await errorCode(await w.visit(l.key, `/assets/${a}/original`))).toEqual([403, "share_forbidden"]);
    expect(await errorCode(await w.visit(l.key, `/assets/${other}/thumbnail`))).toEqual([404, "asset_not_found"]);

    expect(JSON.stringify(await w.json("/shared-links"))).not.toContain(l.key);
    expect(await w.json<SharedLink>(`/shared-links/${l.id}`)).not.toHaveProperty("key");
    const stored = await w.control.prepare("SELECT * FROM photos_shared_link").all();
    expect(JSON.stringify(stored.results)).not.toContain(l.key);
    expect(await w.code(`/shared-links/${l.id}`, "GET", undefined, BEN)).toEqual([404, "not_found"]);
    expect(await w.json("/shared-links", { actor: BEN })).toEqual([]);
  });

  it("stops at once when it expires, is renewed or deleted, or its album goes", async () => {
    const w = await world();
    const a = await w.add(photo(), "image/jpeg");
    await w.run();
    const album = await w.album([a]);
    const l = await link(w, { albumId: album.id, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await w.visit(l.key)).status).toBe(200);
    pass(3_600_001);
    for (const rest of ["", "/assets", `/assets/${a}/original`]) expect(await errorCode(await w.visit(l.key, rest))).toEqual([410, "share_expired"]);
    await w.ok(`/shared-links/${l.id}`, "PATCH", { expiresAt: null });
    expect((await w.visit(l.key)).status).toBe(200);
    const renewed = await w.post<SharedLink & { key: string }>(`/shared-links/${l.id}:renew`, {});
    expect(await errorCode(await w.visit(l.key))).toEqual([404, "not_found"]);
    expect((await w.visit(renewed.key)).status).toBe(200);
    await w.ok(`/albums/${album.id}`, "DELETE");
    expect(await errorCode(await w.visit(renewed.key))).toEqual([404, "not_found"]);

    const single = await link(w, { assetIds: [a] });
    expect((await w.visit(single.key, `/assets/${a}/thumbnail`)).status).toBe(200);
    await w.ok(`/shared-links/${single.id}`, "DELETE");
    expect((await w.visit(single.key, `/assets/${a}/thumbnail`)).status).toBe(404);
  });

  it("follows its photos: one trashed or locked since is no longer shared", async () => {
    const w = await world();
    const [a, b, c] = [await w.add(photo(), "image/jpeg"), await w.add(photo(), "image/jpeg"), await w.add(photo(), "image/jpeg")];
    await w.run();
    const l = await link(w, { assetIds: [a, b, c] });
    for (const [k, d] of Object.entries(w.env)) {
      if (!k.startsWith("DB_IDX")) continue;
      await (d as D1Database).prepare("UPDATE photos_asset SET visibility = 'locked' WHERE id = ?").bind(a).run();
      await (d as D1Database).prepare("UPDATE photos_asset SET trashed_at = 1 WHERE id = ?").bind(b).run();
    }
    expect((await w.visitJson<SharedAsset[]>(l.key, "/assets")).map((x) => x.id)).toEqual([c]);
    expect((await w.visitJson<SharedView>(l.key)).assetCount).toBe(1);
    for (const id of [a, b]) expect((await w.visit(l.key, `/assets/${id}/preview`)).status).toBe(404);
  });

  it("takes photos in and lets them out, for its maker and only their own", async () => {
    const w = await world();
    const [a, b, bens] = [await w.add(photo(), "image/jpeg"), await w.add(photo(), "image/jpeg"), await w.addAs(BEN)];
    const l = await link(w, { assetIds: [a] });
    const at = `/shared-links/${l.id}/assets`;
    expect(await w.code(at, "POST", { assetIds: [b] }, BEN)).toEqual([404, "not_found"]);
    expect(await w.code(`${at}:remove`, "POST", { assetIds: [a] }, BEN)).toEqual([404, "not_found"]);
    expect(await w.code(at, "POST", { assetIds: [] })).toEqual([400, "validation_failed"]);
    expect(await w.post(at, { assetIds: [a, b, bens] })).toEqual({ added: [b], refused: [bens] });
    expect((await w.visitJson<SharedAsset[]>(l.key, "/assets")).map((x) => x.id).sort()).toEqual([a, b].sort());
    expect((await w.json<SharedLink[]>("/shared-links?assets=true"))[0]!.assetIds!.sort()).toEqual([a, b].sort());
    expect(await w.post(`${at}:remove`, { assetIds: [a, bens] })).toEqual({ removed: [a] });
    expect((await w.visit(l.key, `/assets/${a}/thumbnail`)).status).toBe(404);
    const toAlbum = await link(w, { albumId: (await w.album([a])).id });
    expect(await w.code(`/shared-links/${toAlbum.id}/assets`, "POST", { assetIds: [b] })).toEqual([400, "validation_failed"]);
  });

  it("views any photos a person may see, and says nothing of others", async () => {
    const w = await world();
    const [a, bens] = [await w.add(photo(), "image/jpeg"), await w.addAs(BEN)];
    await w.ok(`/assets/${a}`, "PATCH", { favourite: true }).catch(() => undefined);
    const see = async (actor: string) => (await w.post<{ assets: Record<string, { favourite: boolean }> }>("/assets:view", { assetIds: [a, bens] }, actor)).assets;
    expect(Object.keys(await see(BEN))).toEqual([bens]);
    const album = await w.album([a]);
    await w.put(`/albums/${album.id}/members/${BEN}`, { role: "viewer" });
    expect((await see(BEN))[a]).toMatchObject({ favourite: false, deviceId: null });
    expect(await w.code("/assets:view", "POST", { assetIds: "all" })).toEqual([400, "validation_failed"]);
  });

  it("stops when the person who made it leaves the workspace", async () => {
    const w = await world();
    const bens = await w.addAs(BEN);
    await w.run();
    const l = await link(w, { assetIds: [bens] }, BEN);
    expect((await w.visit(l.key)).status).toBe(200);
    w.env.MEMBERSHIP_WORKER = { fetch: async () => Response.json({ data: { memberships: [] } }) };
    pass(61_000);
    expect(await errorCode(await w.visit(l.key))).toEqual([404, "not_found"]);
    expect((await w.visit(l.key, `/assets/${bens}/thumbnail`)).status).toBe(404);
  });

  it("asks for a password on every route, takes few wrong ones, and ends passes when it changes", async () => {
    const w = await world();
    const a = await w.add(photo(), "image/jpeg");
    await w.run();
    const l = await link(w, { assetIds: [a], password: "tiger lily" });
    expect(l).toMatchObject({ hasPassword: true });
    for (const rest of ["", "/assets", `/assets/${a}/thumbnail`, `/assets/${a}/thumbnail?ticket=1999999999999.${"A".repeat(43)}`]) expect(await errorCode(await w.visit(l.key, rest))).toEqual([401, "share_password_required"]);
    const unlock = (password: unknown) => w.visit(l.key, ":unlock", { method: "POST", body: JSON.stringify({ password }) });
    expect(await errorCode(await unlock("lion"))).toEqual([401, "share_password_wrong"]);
    const { pass: given } = ((await (await unlock("tiger lily")).json()) as { data: { pass: string } }).data;
    const withPass = async (p: string, rest = "") => (await w.visit(l.key, rest, { headers: { "x-share-pass": p } })).status;
    expect([await withPass(given), await withPass(given, `/assets/${a}/thumbnail`)]).toEqual([200, 200]);
    // Never in an address, where a log would keep it.
    for (const rest of ["", "/assets", `/assets/${a}/thumbnail`]) for (const name of ["pass", "ticket"]) expect((await w.visit(l.key, `${rest}?${name}=${given}`)).status).toBe(401);
    const later = `${Number(given.slice(0, 13)) + 1}${given.slice(13)}`;
    expect(await withPass(later)).toBe(401);

    // Forty guesses at once: ten are looked at, and then not even the right one.
    const answers = await Promise.all(Array.from({ length: 40 }, (_, i) => unlock(`guess ${i}`)));
    expect(answers.filter((r) => r.status === 401)).toHaveLength(10);
    expect(answers.filter((r) => r.status === 429)).toHaveLength(30);
    expect((await unlock("tiger lily")).status).toBe(429);
    pass(15 * 60_000 + 1);
    expect((await unlock("tiger lily")).status).toBe(200);
    pass(12 * 60 * 60_000);
    expect(await withPass(given)).toBe(401);

    const fresh = ((await (await unlock("tiger lily")).json()) as { data: { pass: string } }).data.pass;
    await w.ok(`/shared-links/${l.id}`, "PATCH", { password: "new words" });
    expect(await withPass(fresh)).toBe(401);
    await w.ok(`/shared-links/${l.id}`, "PATCH", { password: null });
    expect((await w.visit(l.key)).status).toBe(200);
    expect((await w.control.prepare("SELECT password_hash FROM photos_shared_link").first<{ password_hash: null }>())!.password_hash).toBeNull();
  }, 30_000);

  describe("a ticket for one file", () => {
    const PASSWORD = "tiger lily";
    async function open(over: Record<string, unknown> = {}) {
      const w = await world();
      const [a, b] = [await w.add(photo(), "image/jpeg"), await w.add(photo(), "image/jpeg")];
      const film = await w.add(movie({ seconds: 3 }), "video/mp4");
      await w.run();
      const trip = await w.album([a, b, film]);
      const l = await link(w, { albumId: trip.id, password: PASSWORD, showMetadata: true, allowDownload: true, ...over });
      const unlock = async (key = l.key) => ((await (await w.visit(key, ":unlock", { method: "POST", body: JSON.stringify({ password: PASSWORD }) })).json()) as { data: { pass: string } }).data.pass;
      const given = await unlock();
      const ask = (want: unknown, key = l.key, p: string | null = given) => w.visit(key, ":tickets", { method: "POST", body: JSON.stringify(want), ...(p ? { headers: { "x-share-pass": p } } : {}) });
      const tickets = async (want: unknown) => ((await (await ask(want)).json()) as { data: SharedTickets }).data;
      const one = async (assetId: string, part: string) => (await tickets({ files: [{ assetId, part }] })).files[0]!;
      const fileAt = async (path: string, ticket: string | null, headers: Record<string, string> = {}) => w.visit(l.key, `/${path}${ticket ? `?ticket=${ticket}` : ""}`, { headers });
      return { ...w, a, b, film, trip, l, given, unlock, ask, tickets, one, fileAt };
    }

    it("opens that part of that photo, and nothing else, and says nothing of the pass", async () => {
      const w = await open();
      const { ticket, expiresAt } = await w.one(w.a, "thumbnail");
      expect(Date.parse(expiresAt!) - Date.now()).toBeLessThanOrEqual(600_000);
      const res = await w.fileAt(`assets/${w.a}/thumbnail`, ticket);
      expect([res.status, res.headers.get("cache-control"), res.headers.get("referrer-policy")]).toEqual([200, "private, max-age=600", "no-referrer"]);
      for (const path of [`assets/${w.a}/preview`, `assets/${w.a}/original`, `assets/${w.b}/thumbnail`, "assets", "archives", "archives/1"]) expect([path, await errorCode(await w.fileAt(path, ticket))]).toEqual([path, [401, "share_password_required"]]);
      expect((await w.visit(w.l.key, `?ticket=${ticket}`)).status).toBe(401);
      expect((await w.visit(w.l.key, "", { headers: { "x-share-pass": ticket! } })).status).toBe(401);
      expect(ticket).not.toContain(w.given.split(".")[1]);
      // Nor can its end be moved.
      expect((await w.fileAt(`assets/${w.a}/thumbnail`, `${Number(ticket!.slice(0, 13)) + 1}${ticket!.slice(13)}`)).status).toBe(401);
      // It takes the pass to get one, and a ticket is not one.
      for (const p of [null, ticket]) expect(await errorCode(await w.ask({ archives: [1] }, w.l.key, p))).toEqual([401, "share_password_required"]);
      const zip = (await w.tickets({ archives: [1] })).archives[0]!;
      expect((await w.fileAt("archives/1", zip.ticket)).status).toBe(200);
      for (const path of ["archives", "archives/2", `assets/${w.a}/original`]) expect((await w.fileAt(path, zip.ticket)).status).toBe(401);
    });

    it("ends by itself, but not before a video is through or a large file is loaded, ranges included", async () => {
      const w = await open();
      const db = w.env.DB_IDX_00 as D1Database;
      const size = (await db.prepare("SELECT size_bytes FROM photos_asset WHERE id = ?").bind(w.film).first<{ size_bytes: number }>())!.size_bytes;
      await db.prepare("UPDATE photos_asset SET duration_ms = 7200000 WHERE id = ?").bind(w.film).run();
      const [short, long] = [await w.one(w.a, "thumbnail"), await w.one(w.film, "playback")];
      pass(600_001);
      expect((await w.fileAt(`assets/${w.a}/thumbnail`, short.ticket)).status).toBe(401);
      // Two hours of film, paused for a while: the player asks for its next piece by the same address.
      pass(5 * 3_600_000);
      const piece = await w.fileAt(`assets/${w.film}/playback`, long.ticket, { range: "bytes=10-19" });
      expect([piece.status, piece.headers.get("content-range")]).toEqual([206, `bytes 10-19/${size}`]);
      pass(3_600_000 + 600_000);
      expect((await w.fileAt(`assets/${w.film}/playback`, long.ticket, { range: "bytes=10-19" })).status).toBe(401);
      // A big original on a slow line; and never longer than the pass itself would last.
      await db.prepare("UPDATE photos_asset SET size_bytes = 900000000 WHERE id = ?").bind(w.a).run();
      await db.prepare("UPDATE photos_asset SET size_bytes = 90000000000 WHERE id = ?").bind(w.b).run();
      const lasts = async (id: string) => Math.round((Date.parse((await w.one(id, "original")).expiresAt!) - Date.now()) / 60_000);
      expect([await lasts(w.a), await lasts(w.b)]).toEqual([70, 720]);
    });

    it("opens nothing once the link, its password, the photo or the album says no", async () => {
      const w = await open();
      const path = `assets/${w.a}/original`;
      const status = async (t: string | null) => (await w.fileAt(path, t)).status;
      const first = (await w.one(w.a, "original")).ticket;
      expect(await status(first)).toBe(200);
      // Downloads turned off, and on again.
      await w.ok(`/shared-links/${w.l.id}`, "PATCH", { allowDownload: false });
      expect(await status(first)).toBe(403);
      await w.ok(`/shared-links/${w.l.id}`, "PATCH", { allowDownload: true });
      // The photo out of the album, in the trash, locked.
      await w.post(`/albums/${w.trip.id}/assets:remove`, { assetIds: [w.a] });
      expect(await status(first)).toBe(404);
      await w.post(`/albums/${w.trip.id}/assets`, { assetIds: [w.a] });
      await w.post("/assets:trash", { assetIds: [w.a] });
      expect(await status(first)).toBe(404);
      await w.post("/assets:restore", { assetIds: [w.a] });
      expect(await status(first)).toBe(200);
      // The same password again is a new one: what was given for the old ends.
      await w.ok(`/shared-links/${w.l.id}`, "PATCH", { password: PASSWORD });
      expect(await status(first)).toBe(401);
      const fresh = ((await (await w.ask({ files: [{ assetId: w.a, part: "original" }] }, w.l.key, await w.unlock())).json()) as { data: SharedTickets }).data.files[0]!.ticket;
      expect(await status(fresh)).toBe(200);
      // A new key: neither the old address nor the old ticket under the new one.
      const { key } = await w.post<{ key: string }>(`/shared-links/${w.l.id}:renew`, {});
      expect(await status(fresh)).toBe(404);
      expect((await w.visit(key, `/${path}?ticket=${fresh}`)).status).toBe(401);
      await w.ok(`/albums/${w.trip.id}`, "DELETE");
      expect((await w.visit(key, `/${path}?ticket=${fresh}`)).status).toBe(404);
    });

    it("ends with the link, and is of no use for another", async () => {
      const w = await open({ expiresAt: new Date(Date.now() + 120_000).toISOString() });
      const { ticket, expiresAt } = await w.one(w.a, "preview");
      expect(expiresAt).toBe(w.l.expiresAt);
      const other = await link(w, { albumId: w.trip.id, password: PASSWORD });
      expect((await w.visit(other.key, `/assets/${w.a}/preview?ticket=${ticket}`)).status).toBe(401);
      pass(120_001);
      expect(await errorCode(await w.fileAt(`assets/${w.a}/preview`, ticket))).toEqual([410, "share_expired"]);
    });

    it("is not given for what the link does not share, nor needed without a password", async () => {
      const w = await open({ allowDownload: false });
      const hidden = await w.add(photo(), "image/jpeg");
      const files = [{ assetId: w.a, part: "original" }, { assetId: hidden, part: "thumbnail" }, { assetId: w.a, part: "preview" }];
      const got = await w.tickets({ files, archives: [1] });
      expect([got.files.map((f) => f.part), got.archives, got.refused]).toEqual([["preview"], [], files.slice(0, 2)]);
      for (const bad of [{}, { files: [{ assetId: "x", part: "preview" }] }, { files: [{ assetId: w.a, part: "secrets" }] }, { files: "all" }, { files: [null] }, { archives: [0] }, { archives: Array(201).fill(1) }]) expect(await errorCode(await w.ask(bad))).toEqual([400, "validation_failed"]);
      expect((await w.visit(w.l.key, ":tickets")).status).toBe(405);
      await w.ok(`/shared-links/${w.l.id}`, "PATCH", { password: null });
      expect((await w.tickets({ files: [files[2]] })).files).toEqual([{ ...files[2], ticket: null, expiresAt: null }]);
      expect((await w.fileAt(`assets/${w.a}/preview`, null)).status).toBe(200);
    });
  });

  it("tells a visitor nothing of where, when or with what, by any part of any file, unless its maker shows it", async () => {
    const w = await world();
    const place = "+27.7172+085.3240/";
    const words: Tags = { 0x010f: { ascii: "SecretCam" }, 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 10:00:00" }, 0x9011: { ascii: "+00:00" } } }, 0x8825: { ifd: { 1: { ascii: "N" }, 2: { ratio: [[27, 1], [43, 1], [192, 100]] }, 3: { ascii: "E" }, 4: { ratio: [[85, 1], [19, 1], [2640, 100]] } } } };
    const film = (brand = "isom", more: Uint8Array[] = []) => movie({ brand, created: Date.UTC(2023, 4, 1, 10), extra: [box("udta", box("\xa9xyz", u16(place.length), u16(0), place)), ...more] });
    const secret = [Uint8Array.from([...u32(27), ...u32(1), ...u32(43), ...u32(1), ...u32(192), ...u32(100)]), new TextEncoder().encode("SecretCam"), new TextEncoder().encode(place)];
    const holds = (b: Uint8Array) => secret.some((x) => Buffer.from(b).includes(Buffer.from(x)));
    const still = (n: number) => jpeg(exifSegment({ ...words, 0x0131: { ascii: `n${n}` } }), sof(4000, 3000));
    const xmp = (length: number) => xmpSegment(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${length}"/></rdf:RDF></x:xmpmeta>`);

    const clip = await w.add(film("qt  "), "video/quicktime");
    const files = {
      photo: await w.add(still(1), "image/jpeg", { "x-pixelroll-filename": "home.jpg" }),
      video: await w.add(film("mp42"), "video/mp4"),
      live: await w.add(still(2), "image/jpeg", { "x-pixelroll-live-video": clip }),
      motion: await w.add(bytes(jpeg(exifSegment({ ...words, 0x0131: { ascii: "n3" } }), xmp(film("mp41").length), sof(4000, 3000)), film("mp41")), "image/jpeg"),
    };
    await w.run();
    // The originals do say it, or this would prove nothing.
    for (const id of Object.values(files)) expect([id, holds(new Uint8Array(await (await w.photos(`/assets/${id}/original`)).arrayBuffer()))]).toEqual([id, true]);
    const album = await w.album(Object.values(files));
    const l = await link(w, { albumId: album.id });
    const parts = ["thumbnail", "preview", "original", "playback", "motion"];
    const look = async (key: string) => {
      const leaks: string[] = [];
      for (const [name, id] of Object.entries(files)) for (const part of parts) {
        const res = await w.visit(key, `/assets/${id}/${part}`);
        if (holds(new Uint8Array(await res.arrayBuffer())) || res.headers.get("content-disposition")) leaks.push(`${name} ${part}`);
      }
      return leaks;
    };
    expect(await look(l.key)).toEqual([]);
    const list = JSON.stringify(await (await w.visit(l.key, "/assets")).json());
    for (const word of ["home.jpg", "2023", String(Date.UTC(2023, 4, 1, 10)), "SecretCam", "27.7"]) expect(list).not.toContain(word);
    // What cannot be played is not offered.
    expect((await w.visitJson<SharedAsset[]>(l.key, "/assets")).filter((x) => x.playback || x.motion)).toEqual([]);
    // Shown, it is all there: this test looks where it should.
    await w.ok(`/shared-links/${l.id}`, "PATCH", { showMetadata: true });
    expect(await look(l.key)).toEqual(["photo original", "video playback", "live motion", "motion motion"].filter((x) => !x.endsWith("original")));
    await w.ok(`/shared-links/${l.id}`, "PATCH", { allowDownload: true });
    expect(await look(l.key)).toEqual(["photo original", "video original", "video playback", "live original", "live motion", "motion original", "motion motion"]);
    await w.ok(`/shared-links/${l.id}`, "PATCH", { showMetadata: false });
    expect(await look(l.key)).toEqual([]);
  });

  it("plays a made copy where details are hidden, and pages without saying when a photo was taken", async () => {
    const w = await world();
    const hevc = await w.add(movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1, 10), codec: "hvc1" }), "video/quicktime");
    await w.run();
    const ids = await w.copies(await w.add(photo(), "image/jpeg"), 220);
    const album = await w.album([hevc, ...ids]);
    const l = await link(w, { albumId: album.id });
    const first = (await (await w.visit(l.key, "/assets")).json()) as { data: SharedAsset[]; meta: { cursor: string } };
    expect(first.meta.cursor).toBe(first.data.at(-1)!.id);
    const next = (await (await w.visit(l.key, `/assets?cursor=${first.meta.cursor}`)).json()) as { data: SharedAsset[]; meta: { cursor: string | null } };
    expect(new Set([...first.data, ...next.data].map((x) => x.id)).size).toBe(221);
    expect(next.meta.cursor).toBeNull();
    const outside = await w.add(photo(), "image/jpeg");
    for (const c of ["x", outside, `1.${ids[0]}`]) expect(await errorCode(await w.visit(l.key, `/assets?cursor=${c}`))).toEqual([400, "validation_failed"]);
    const shown = [...first.data, ...next.data].find((x) => x.id === hevc);
    expect(shown).toMatchObject({ playback: "preview" });
    expect(await (await w.visit(l.key, `/assets/${hevc}/playback`)).text()).toBe("video output");
  });

  it("gives no downloads without details: refuses to be asked for both, and says when it ended them", async () => {
    const w = await world();
    const a = await w.add(photo(), "image/jpeg");
    expect(await w.code("/shared-links", "POST", { assetIds: [a], allowDownload: true })).toEqual([400, "validation_failed"]);
    expect(await w.code("/shared-links", "POST", { assetIds: [a], allowDownload: true, showMetadata: false })).toEqual([400, "validation_failed"]);
    const l = await link(w, { assetIds: [a], allowDownload: true, showMetadata: true });
    expect(l).toMatchObject({ allowDownload: true, showMetadata: true });
    expect(await w.ok(`/shared-links/${l.id}`, "PATCH", { showMetadata: false })).toMatchObject({ allowDownload: false, showMetadata: false });
    expect(await w.code(`/shared-links/${l.id}`, "PATCH", { allowDownload: true })).toEqual([400, "validation_failed"]);
    // Showing details again does not bring downloads back by itself.
    expect(await w.ok(`/shared-links/${l.id}`, "PATCH", { showMetadata: true })).toMatchObject({ allowDownload: false, showMetadata: true });
    await expect(w.control.prepare("UPDATE photos_shared_link SET allow_download = 1, show_metadata = 0").run()).rejects.toThrow(/CHECK/);
  });

  it("allows a download, or names and dates, only where its maker did", async () => {
    const w = await world();
    const a = await w.add(photo(), "image/jpeg", { "x-pixelroll-filename": "beach.jpg" });
    await w.run();
    const l = await link(w, { assetIds: [a], allowDownload: false, showMetadata: true });
    expect(await errorCode(await w.visit(l.key, `/assets/${a}/original`))).toEqual([403, "share_forbidden"]);
    expect((await w.visit(l.key, `/assets/${a}/preview`)).status).toBe(200);
    const [shown] = await w.visitJson<SharedAsset[]>(l.key, "/assets");
    expect(shown).toMatchObject({ name: "beach.jpg", takenAt: "2023-05-01T10:00:00.000Z" });
    expect(shown).not.toHaveProperty("sizeBytes");
    await w.ok(`/shared-links/${l.id}`, "PATCH", { allowDownload: true });
    expect((await w.visit(l.key, `/assets/${a}/original`)).headers.get("content-disposition")).toContain("beach.jpg");
  });

  it("takes a visitor's photo only where allowed, into the owner's library, and tells them nothing", async () => {
    const w = await world();
    const known = photo();
    const had = await w.add(known, "image/jpeg");
    const album = await w.album();
    const give = (key: string, file: Uint8Array, headers: Record<string, string> = {}) => w.visit(key, "/assets", { method: "POST", body: file as never, headers: { "content-type": "image/jpeg", ...headers } });
    const closed = await link(w, { albumId: album.id });
    expect(await errorCode(await give(closed.key, photo()))).toEqual([403, "share_forbidden"]);
    const open = await link(w, { albumId: album.id, allowUpload: true });
    const res = await give(open.key, photo(), { "x-pixelroll-favourite": "true", "x-pixelroll-live-video": had, "x-actor-subject-id": BEN });
    expect([res.status, await res.json()]).toEqual([201, { data: { accepted: true }, meta: expect.anything() }]);
    // A photo the owner already had gets the same answer.
    expect(((await (await give(open.key, known)).json()) as { data: unknown }).data).toEqual({ accepted: true });
    const inside = await w.json<PhotoAsset[]>(`/albums/${album.id}/assets`);
    expect(inside).toHaveLength(2);
    expect(inside.every((x) => x.ownerId === ANA && x.libraryId === w.libraryId && !x.favourite)).toBe(true);
    expect(await w.json<SharedLink>(`/shared-links/${open.id}`)).toMatchObject({ uploads: 2 });
    await w.control.prepare("UPDATE photos_shared_link SET uploads = 1000").run();
    expect(await errorCode(await give(open.key, photo()))).toEqual([409, "quota_exceeded"]);
    expect(await w.code("/shared-links", "POST", { assetIds: [had], allowUpload: true })).toEqual([400, "validation_failed"]);
  });

  it("tells whoever may read a photo its checksum, and a visitor none", async () => {
    const w = await world();
    const file = photo();
    const sum = createHash("sha1").update(file).digest("hex");
    const id = await w.add(file, "image/jpeg");
    expect((await w.json<PhotoAsset>(`/assets/${id}`)).checksum).toBe(sum);
    const { assets } = await w.post<{ assets: Record<string, PhotoAsset> }>("/assets:view", { assetIds: [id] });
    expect(assets[id]!.checksum).toBe(sum);
    const { changes } = await w.json<{ changes: { asset?: PhotoAsset }[] }>("/changes?since=0");
    expect(changes.flatMap((c) => c.asset?.checksum ?? [])).toContain(sum);
    const link = await w.post<SharedLink>("/shared-links", { assetIds: [id], allowDownload: true, showMetadata: true });
    for (const rest of ["", "/assets"]) expect(await (await w.visit(link.key!, rest)).text()).not.toContain(sum);
  });

  it("answers the same for every key that does not work, and lets a visitor nowhere else", async () => {
    const w = await world();
    for (const key of ["x", "A".repeat(43), "..%2f..", "%00"]) expect((await w.visit(key)).status).toBe(404);
    for (const path of [`/v1/public/organizations/${ORG}/photos/albums`, "/v1/public/photos", "/v1/public/photos/shares/"]) {
      expect((await route(new Request(`https://p${path}`, { headers: { "x-actor-subject-id": ANA } }), w.env as never)).status).toBe(404);
    }
    for (const body of [{}, { albumId: "alb_x", assetIds: [] }, { assetIds: "all" }, { assetIds: [], expiresAt: "yesterday" }]) expect([400, 404]).toContain((await w.code("/shared-links", "POST", body))[0]);
    const a = await w.add(photo(), "image/jpeg");
    for (const extra of [{ expiresAt: "2001-01-01T00:00:00Z" }, { password: "abc" }, { allowUpload: "yes" }]) expect(await w.code("/shared-links", "POST", { assetIds: [a], ...extra })).toEqual([400, "validation_failed"]);
  });
});

describe("other workspaces", () => {
  it("cannot reach an album, a photo, a partner or a link by its id", async () => {
    const w = await world();
    const a = await w.add(photo(), "image/jpeg");
    const album = await w.album([a]);
    const l = await w.post<SharedLink>("/shared-links", { albumId: album.id });
    await w.json("/tenants", { method: "POST", org: OTHER_ORG });
    // The same person, in their other workspace.
    for (const path of [`/assets/${a}`, `/albums/${album.id}`, `/albums/${album.id}/assets`, `/shared-links/${l.id}`]) expect((await w.photos(path, { org: OTHER_ORG })).status).toBe(404);
    const theirs = await w.json<PhotoAlbum>("/albums", { method: "POST", body: JSON.stringify({ name: "Other", assetIds: [a] }), org: OTHER_ORG });
    expect(theirs.assetCount).toBe(0);
    expect((await w.photos(`/albums/${album.id}`, { org: OTHER_ORG, actor: BEN })).status).toBe(404);
  });
});

describe("two people on one Immich server", () => {
  it("gives each their own photos in the app, and uploads to their own library", async () => {
    const w = await world();
    const env = { ...w.env, PUBLIC_GATEWAY_URL: "https://gw.test", PHOTOS_WORKER: { fetch: (u: string, i?: RequestInit) => route(new Request(u, i), w.env as never) } } as never;
    const usr = (n: string) => `usr_${n.repeat(32)}`;
    const people: Record<string, string> = { [usr("a")]: "owner", [usr("b")]: "member" };
    w.env.MEMBERSHIP_WORKER = { fetch: async (_u: string, i?: RequestInit) => {
      const { subject, orgId } = JSON.parse(String(i?.body)) as { subject: { id: string }; orgId: string };
      return Response.json({ data: { memberships: people[subject.id] ? [{ kind: "role_assignment", role: people[subject.id], scope: { kind: "organization", orgId } }] : [] } });
    } };
    (env as { MEMBERSHIP_WORKER: unknown }).MEMBERSHIP_WORKER = w.env.MEMBERSHIP_WORKER;
    const platform = async <T>(actor: string, path: string, body: unknown): Promise<T> => {
      const res = await gateway(new Request(`https://immich-gateway.internal/v1/organizations/${ORG}/immich-servers${path}`, { method: "POST", body: JSON.stringify(body), headers: { "x-actor-subject-id": actor, "x-actor-email": `${actor.slice(4, 5)}@example.com` } }), env);
      return ((await res.json()) as { data: T }).data;
    };
    await w.json("/tenants/current", { actor: usr("a") });
    const server = await platform<{ id: string }>(usr("a"), "", { name: "Home", slug: "home" });
    const signIn = async (actor: string) => {
      const { password } = await platform<{ password: string }>(actor, `/${server.id}/app-passwords`, { label: "Phone" });
      const res = await gateway(new Request("https://gw.test/s/home/api/auth/login", { method: "POST", body: JSON.stringify({ email: `${actor.slice(4, 5)}@example.com`, password }) }), env);
      const { accessToken } = (await res.json()) as { accessToken: string };
      return (path: string, init: RequestInit = {}) => gateway(new Request(`https://gw.test/s/home/api${path}`, { ...init, headers: { authorization: `Bearer ${accessToken}`, ...(init.headers as Record<string, string>) } }), env);
    };
    const [a, b] = [await signIn(usr("a")), await signIn(usr("b"))];
    const upload = async (app: typeof a) => {
      const form = new FormData();
      form.set("assetData", new File([photo() as never], "\u5bcc\u58eb\u5c71.jpg", { type: "image/jpeg" }));
      form.set("fileCreatedAt", "2023-05-01T10:00:00Z");
      return ((await (await app("/assets", { method: "POST", body: form })).json()) as { id: string }).id;
    };
    const [hers, his] = [await upload(a), await upload(b)];
    expect((await a(`/assets/${hers}`)).status).toBe(200);
    expect(((await (await b(`/assets/${his}`)).json()) as { originalFileName: string }).originalFileName).toBe("\u5bcc\u58eb\u5c71.jpg");
    expect([(await a(`/assets/${his}`)).status, (await b(`/assets/${hers}`)).status, (await b(`/assets/${hers}/original`)).status]).toEqual([400, 400, 400]);
    const months = async (app: typeof a) => (await app("/timeline/buckets")).json();
    expect([await months(a), await months(b)]).toEqual([[{ timeBucket: "2023-05-01", count: 1 }], [{ timeBucket: "2023-05-01", count: 1 }]]);
  });
});

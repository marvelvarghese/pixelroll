import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { route as gateway } from "@immich-gateway-worker/router";
import { exifSegment, jpeg, sof } from "../../media/src/build";
import { restoreGlobals } from "./hub-world";
import { ANN, BEN, immichWorld, OWNER, uuidOf, type ImmichWorld } from "./immich-world";

// PXK-5: albums, people, comments, partners and shared links through the
// Immich API. Immich's own suite checks the shapes; here is who may do what.

afterEach(restoreGlobals);

type Msg = { message: string };
const post = (body: unknown) => ({ method: "POST", body });
const put = (body: unknown) => ({ method: "PUT", body });
const del = (body?: unknown) => ({ method: "DELETE", ...(body === undefined ? {} : { body }) });

async function home() {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer("home");
  const [owner, ann, ben] = [await w.signIn(OWNER, server, "home"), await w.signIn(ANN, server, "home"), await w.signIn(BEN, server, "home")];
  const as = (token: string | null) => <T = Record<string, unknown>>(path: string, init?: Parameters<ImmichWorld["app"]>[3]) => w.app<T>("home", token, path, init);
  return { w, server, owner: as(owner), ann: as(ann), ben: as(ben), nobody: as(null), tokens: { owner, ann, ben } };
}
/** Two servers of one person's: their own library on one, and one they were let into on the other. */
async function two() {
  const w = await immichWorld();
  await w.connect();
  await w.letIn(ANN, OWNER, "editor");
  const a = await w.createServer("family", { libraryIds: [await w.libraryOf(OWNER)] });
  const b = await w.createServer("club", { libraryIds: [await w.libraryOf(ANN)] });
  return { w, family: await w.signIn(OWNER, a, "family"), club: await w.signIn(OWNER, b, "club") };
}
type Album = { id: string; assetCount: number; shared: boolean; albumUsers: { user: { id: string }; role: string }[] };
type Link = { id: string; key: string; slug: string | null; password: string | null; assets: { id: string }[] };

/** A photo that says where it was taken, and with what. */
const placed = () => jpeg(exifSegment({ 0x010f: { ascii: "TellTale" }, 0x8825: { ifd: { 1: { ascii: "N" }, 2: { ratio: [[41, 1], [8, 1], [3512, 100]] }, 3: { ascii: "W" }, 4: { ratio: [[8, 1], [36, 1], [4012, 100]] } } } }), sof(4000, 3000));

describe("albums", () => {
  it("keeps an album to its people, and each to their role", async () => {
    const { w, owner, ann, ben, nobody, tokens } = await home();
    const [mine, hers] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.ann)];
    const album = (await owner<Album>("/albums", post({ albumName: "Nepal", assetIds: [mine], albumUsers: [{ userId: uuidOf(ANN), role: "viewer" }] }))).body;
    expect(album.albumUsers.map((x) => [x.user.id, x.role])).toEqual([[uuidOf(OWNER), "owner"], [uuidOf(ANN), "viewer"]]);

    // Not on it: the same words as for one that is not there.
    for (const [path, init] of [[`/albums/${album.id}`, {}], [`/albums/${album.id}`, { method: "PATCH", body: { albumName: "x" } }], [`/albums/${album.id}`, del()], [`/albums/${album.id}/assets`, put({ ids: [mine] })], [`/albums/${album.id}/users`, put({ albumUsers: [{ userId: uuidOf(BEN) }] })], [`/activities?albumId=${album.id}`, {}]] as const) {
      const r = await ben<Msg>(path, init);
      expect([path, r.status]).toEqual([path, 400]);
      expect(r.body.message).toMatch(/^Not found or no album/);
    }
    expect((await nobody(`/albums/${album.id}`)).status).toBe(401);

    // A viewer looks: the photo too, but not who likes it.
    expect((await ann<Album>(`/albums/${album.id}`)).body.assetCount).toBe(1);
    expect((await ann(`/assets/${mine}`)).body).toMatchObject({ id: mine, isFavorite: false, ownerId: uuidOf(OWNER) });
    expect((await ben(`/assets/${mine}`)).status).toBe(400);
    expect((await ann<Msg>(`/albums/${album.id}/assets`, put({ ids: [hers] }))).body.message).toBe("Not found or no albumAsset.create access");
    expect((await ann<Msg>(`/albums/${album.id}/assets`, del({ ids: [mine] }))).body.message).toBe("Not found or no albumAsset.delete access");
    // She cannot make herself an editor.
    expect((await ann<Msg>(`/albums/${album.id}/user/${uuidOf(ANN)}`, put({ role: "editor" }))).body.message).toBe("Not found or no album.share access");
    expect((await ann(`/albums/${album.id}`)).body).toMatchObject({ albumUsers: [{}, { role: "viewer" }] });

    expect((await owner(`/albums/${album.id}/user/${uuidOf(ANN)}`, put({ role: "editor" }))).status).toBe(204);
    // An editor adds what is hers, and never what is not.
    expect((await ann(`/albums/${album.id}/assets`, put({ ids: [hers, hers, mine] }))).body).toEqual([{ id: hers, success: true }, { id: hers, success: false, error: "duplicate" }, { id: mine, success: false, error: expect.stringMatching(/duplicate|no_permission/) }]);
    expect((await ann(`/albums/${album.id}`, { method: "PATCH", body: { albumName: "Mine now" } })).status).toBe(400);

    // Off the album, she sees neither it nor its photos, at once.
    expect((await owner(`/albums/${album.id}/user/${uuidOf(ANN)}`, del())).status).toBe(204);
    expect((await ann(`/albums/${album.id}`)).status).toBe(400);
    expect((await ann(`/assets/${mine}`)).status).toBe(400);
  });

  it("shares only with people of the server", async () => {
    const { w, owner, tokens } = await home();
    const photo = await w.backUp("home", tokens.owner);
    for (const userId of ["9".repeat(8) + "-0000-4000-8000-000000000000", uuidOf("usr_" + "0".repeat(31) + "2")]) expect((await owner<Msg>("/albums", post({ albumName: "x", assetIds: [photo], albumUsers: [{ userId, role: "editor" }] }))).body.message).toBe("Invalid user");
    expect((await owner<Album[]>("/albums")).body).toEqual([]);
    // Ben has left the workspace.
    w.roles.delete(BEN);
    expect((await owner<Msg>("/albums", post({ albumName: "x", albumUsers: [{ userId: uuidOf(BEN), role: "editor" }] }))).body.message).toBe("Invalid user");
  });

  it("shows nothing of another server's libraries, and takes none of its photos", async () => {
    const { w, family, club } = await two();
    const there = await w.backUp("club", club);
    const here = await w.backUp("family", family);
    const as = (slug: string, token: string) => <T = Record<string, unknown>>(path: string, init?: Parameters<ImmichWorld["app"]>[3]) => w.app<T>(slug, token, path, init);
    const [fam, clb] = [as("family", family), as("club", club)];
    // A session is one server's.
    expect((await w.app("club", family, "/albums")).status).toBe(401);
    expect((await w.app("family", club, "/albums")).status).toBe(401);
    expect((await clb(`/assets/${there}`)).status).toBe(200);
    expect((await fam(`/assets/${there}`)).status).toBe(400);
    expect((await fam<Msg>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [there] }))).body.message).toBe("Not found or no asset.share access");
    const album = (await fam<Album>("/albums", post({ albumName: "a", assetIds: [here] }))).body;
    expect((await fam(`/albums/${album.id}/assets`, put({ ids: [there] }))).body).toEqual([{ id: there, success: false, error: "no_permission" }]);

    // In the album from elsewhere, it is still not this server's to take out.
    await w.native(OWNER, `/albums/${fromImmichId(album.id, "alb")}/assets`, { method: "POST", body: JSON.stringify({ assetIds: [fromImmichId(there, "ast")] }) });
    expect((await fam(`/albums/${album.id}/assets`, del({ ids: [there] }))).body).toEqual([{ id: there, success: false, error: "not_found" }]);

    const link = (await clb<Link>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [there], slug: "club-only" }))).body;
    expect((await w.app<Link>("club", null, `/shared-links/me?key=${link.key}`)).body.assets.map((x) => x.id)).toEqual([there]);
    expect((await fam<Link[]>("/shared-links")).body).toEqual([]);
    expect((await fam<Msg>(`/shared-links/${link.id}`, del())).body.message).toBe("Shared link not found");
    expect((await w.app<Msg>("family", null, "/shared-links/me?slug=club-only")).body.message).toBe("Invalid share key");
    for (const rest of ["", "/thumbnail", "/original"]) expect((await w.app("family", null, `/assets/${there}${rest}?key=${link.key}`)).status).toBe(400);
  });
});

describe("comments and partners", () => {
  it("lets people on an album talk, and take back only what they may", async () => {
    const { w, owner, ann, ben, tokens } = await home();
    const photo = await w.backUp("home", tokens.owner);
    const album = (await owner<Album>("/albums", post({ albumName: "Nepal", assetIds: [photo], albumUsers: [{ userId: uuidOf(ANN), role: "viewer" }] }))).body;
    const said = await ann<{ id: string }>("/activities", post({ albumId: album.id, assetId: photo, type: "comment", comment: "Lovely" }));
    expect(said.status).toBe(201);
    expect((await ann("/activities", post({ albumId: album.id, type: "like" }))).status).toBe(201);
    expect((await ann("/activities", post({ albumId: album.id, type: "like" }))).status).toBe(200);
    expect((await owner<{ comment: string }[]>(`/activities?albumId=${album.id}&assetId=${photo}`)).body.map((x) => x.comment)).toEqual(["Lovely"]);
    expect((await owner(`/activities/statistics?albumId=${album.id}`)).body).toEqual({ comments: 1, likes: 1 });
    expect((await ben("/activities", post({ albumId: album.id, type: "like" }))).status).toBe(400);
    expect((await ben<Msg>(`/activities/${said.body.id}`, del())).body.message).toBe("Not found or no activity.delete access");
    expect((await owner(`/activities/${said.body.id}`, del())).status).toBe(204);
    expect((await owner(`/activities/${said.body.id}`, del())).status).toBe(400);
  });

  it("makes partners one way", async () => {
    const { owner, ann } = await home();
    expect((await owner("/partners", post({ sharedWithId: uuidOf(ANN) }))).body).toMatchObject({ id: uuidOf(ANN), inTimeline: false });
    expect((await owner<Msg>("/partners", post({ sharedWithId: uuidOf(ANN) }))).body.message).toBe("Partner already exists");
    expect((await ann<{ id: string }[]>("/partners?direction=shared-with")).body.map((x) => x.id)).toEqual([uuidOf(OWNER)]);
    expect((await ann<unknown[]>("/partners?direction=shared-by")).body).toEqual([]);
    // Whether it is in her timeline is hers to say, and stopping is the owner's.
    expect((await owner(`/partners/${uuidOf(ANN)}`, put({ inTimeline: true }))).status).toBe(400);
    expect((await ann(`/partners/${uuidOf(OWNER)}`, put({ inTimeline: true }))).body).toMatchObject({ inTimeline: true });
    expect((await ann(`/partners/${uuidOf(OWNER)}`, del())).status).toBe(400);
    expect((await owner(`/partners/${uuidOf(ANN)}`, del())).status).toBe(204);
    expect((await ann<unknown[]>("/partners?direction=shared-with")).body).toEqual([]);
  });
});

describe("shared links", () => {
  const page = (w: ImmichWorld, path: string, init?: RequestInit) => gateway(new Request(`https://gw.test${path}`, init), w.env as never);

  it("opens only what it shares, only here, and only while it stands", async () => {
    const { w, server, owner, ann, nobody, tokens } = await home();
    const [shown, hidden] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.owner)];
    await w.run();
    const made = await owner<Link>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [shown], slug: "nepal-23" }));
    expect(made.status).toBe(201);
    const { key, id } = made.body;
    const q = `key=${key}`;

    expect((await nobody<Link>(`/shared-links/me?${q}`)).body.assets.map((a) => a.id)).toEqual([shown]);
    expect((await nobody(`/shared-links/me?slug=nepal-23`)).status).toBe(200);
    expect((await nobody(`/assets/${shown}/thumbnail?${q}`)).status).toBe(200);
    expect((await nobody(`/assets/${hidden}/thumbnail?${q}`)).status).toBe(400);
    expect((await nobody(`/assets/${hidden}/original?${q}`)).status).toBe(400);
    expect((await nobody(`/assets/${hidden}?${q}`)).status).toBe(400);
    // A link opens nothing else, and it is all its visitor is, whoever they are.
    for (const path of ["/albums", "/users/me", "/shared-links", "/api-keys", "/partners?direction=shared-by"]) {
      expect((await nobody(`${path}${path.includes("?") ? "&" : "?"}${q}`)).status).toBe(403);
      expect((await owner(`${path}${path.includes("?") ? "&" : "?"}${q}`)).status).toBe(403);
    }
    expect((await nobody("/assets", { method: "DELETE", body: { ids: [shown] }, headers: { "x-immich-share-key": key } })).status).toBe(403);
    // Not its visitors' to add to.
    const f = new FormData();
    f.set("assetData", new File([w.photo() as never], "a.jpg", { type: "image/jpeg" }));
    expect((await nobody(`/assets?${q}`, { method: "POST", body: f })).status).toBe(403);

    // Nobody else's to see or change.
    for (const init of [{}, { method: "PATCH", body: { password: null } }, del()]) expect((await ann<Msg>(`/shared-links/${id}`, init)).body.message).toBe("Shared link not found");
    expect((await ann<Msg>(`/shared-links/${id}/assets`, put({ assetIds: [hidden] }))).body.message).toBe("Shared link not found");
    // Ann cannot share the owner's photos.
    expect((await ann<Msg>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [shown] }))).body.message).toBe("Not found or no asset.share access");
    expect((await ann<Msg>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [await w.backUp("home", tokens.ann)], slug: "nepal-23" }))).body.message).toBe("Failed to save shared link");

    // Paused: nothing. And then deleted: nothing, ever.
    expect((await w.platform(OWNER, `/${server.id}:pause`, "POST")).status).toBe(200);
    expect((await nobody(`/shared-links/me?${q}`)).status).toBe(503);
    expect((await page(w, `/s/home/share/${key}`)).status).toBe(503);
    await w.platform(OWNER, `/${server.id}:resume`, "POST");
    expect((await page(w, `/s/home/share/${key}`)).status).toBe(200);
    expect((await owner(`/shared-links/${id}`, del())).status).toBe(204);
    expect((await nobody<Msg>(`/shared-links/me?${q}`)).body.message).toBe("Invalid share key");
    expect((await page(w, `/s/home/share/${key}`)).status).toBe(404);
    expect((await page(w, `/s/home/s/nepal-23`)).status).toBe(404);
    // Its address is free again.
    expect((await owner("/shared-links", post({ type: "INDIVIDUAL", assetIds: [shown], slug: "nepal-23" }))).status).toBe(201);
  });

  it("ends with its maker's place on the server, and with what is taken out of it", async () => {
    const { w, ann, nobody, tokens } = await home();
    const [a, b] = [await w.backUp("home", tokens.ann), await w.backUp("home", tokens.ann)];
    const link = (await ann<Link>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [a] }))).body;
    expect((await ann(`/shared-links/${link.id}/assets`, put({ assetIds: [a, b] }))).body).toEqual([{ assetId: a, success: false, error: "duplicate" }, { assetId: b, success: true }]);
    const seen = async () => (await nobody<Link>(`/shared-links/me?key=${link.key}`)).body.assets.map((x) => x.id).sort();
    expect(await seen()).toEqual([a, b].sort());
    await ann(`/shared-links/${link.id}/assets`, del({ assetIds: [a] }));
    expect(await seen()).toEqual([b]);
    w.roles.delete(ANN);
    expect((await nobody<Msg>(`/shared-links/me?key=${link.key}`)).body.message).toBe("Invalid share key");
  });

  it("asks for the password everywhere, and never shows it", async () => {
    const { w, owner, nobody, tokens } = await home();
    const photo = await w.backUp("home", tokens.owner);
    const link = (await owner<Link>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [photo], password: "tiger lily" }))).body;
    expect(JSON.stringify((await owner("/shared-links")).body)).not.toContain("tiger");
    for (const path of ["/shared-links/me", `/assets/${photo}`, `/assets/${photo}/thumbnail`, "/timeline/buckets"]) expect((await nobody<Msg>(`${path}?key=${link.key}`)).body.message).toBe("Password required");
    expect((await nobody<Msg>(`/shared-links/login?key=${link.key}`, post({ password: "lion" }))).body.message).toBe("Invalid password");
    const form = (password: string) => page(w, `/s/home/share/${link.key}`, { method: "POST", body: new URLSearchParams({ password }), headers: { "content-type": "application/x-www-form-urlencoded" } });
    const ask = await page(w, `/s/home/share/${link.key}`);
    expect(await ask.text()).not.toContain("og:image");
    expect((await form("lion")).status).toBe(401);
    const ok = await form("tiger lily");
    expect(ok.status).toBe(303);
    const cookie = ok.headers.get("set-cookie")!;
    expect(cookie).toMatch(/; Path=\/s\/home; HttpOnly; Secure; SameSite=Lax$/);
    const headers = { cookie: cookie.split(";")[0]! };
    expect((await nobody(`/shared-links/me?key=${link.key}`, { headers })).status).toBe(200);
    // What stands for a password is not one for a new link, and does not leave it open either.
    const before = (await owner<Link[]>("/shared-links")).body.length;
    const copied = await owner<Msg>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [photo], password: link.password }));
    expect([copied.status, copied.body.message, (await owner<Link[]>("/shared-links")).body.length]).toEqual([400, "password: choose one for this link", before]);
    // The app sends back what it was shown: that changes nothing. A new password ends every visit.
    await owner(`/shared-links/${link.id}`, { method: "PATCH", body: { password: link.password, description: "Trek" } });
    expect((await nobody(`/shared-links/me?key=${link.key}`, { headers })).status).toBe(200);
    await owner(`/shared-links/${link.id}`, { method: "PATCH", body: { password: "snow leopard" } });
    expect((await nobody(`/shared-links/me?key=${link.key}`, { headers })).status).toBe(401);
  });

  it("keeps the key encrypted, and lists it only while it is the link's", async () => {
    const { w, owner, tokens } = await home();
    const photo = await w.backUp("home", tokens.owner);
    const link = (await owner<Link>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [photo] }))).body;
    const row = await (w.env.DB_CONTROL as D1Database).prepare("SELECT * FROM immich_shared_link").first<{ sealed_key: string }>();
    expect(row!.sealed_key).not.toContain(link.key);
    expect((await owner<Link[]>("/shared-links")).body[0]!.key).toBe(link.key);
    const native = fromImmichId(link.id, "shl")!;
    await w.native(OWNER, `/shared-links/${native}:renew`, { method: "POST" });
    expect((await owner<Link[]>("/shared-links")).body[0]!.key).toBe("");
    // One made in the console is here too, without its key.
    const theirs = await w.native<{ id: string }>(OWNER, "/shared-links", { method: "POST", body: JSON.stringify({ assetIds: [fromImmichId(photo, "ast")] }) });
    expect((await owner<Link[]>("/shared-links")).body.find((l) => l.id === toImmichId(theirs.id))).toMatchObject({ key: "" });
  });

  it("escapes what people wrote", async () => {
    const { w, owner, tokens } = await home();
    const photo = await w.backUp("home", tokens.owner, { filename: `"><script>x.jpg` });
    const album = (await owner<Album>("/albums", post({ albumName: `<img src=x onerror=alert(1)>`, assetIds: [photo] }))).body;
    const link = (await owner<Link>("/shared-links", post({ type: "ALBUM", albumId: album.id, description: `"/><script>alert(2)</script>` }))).body;
    const res = await page(w, `/s/home/share/${link.key}`);
    const html = await res.text();
    expect(html).not.toMatch(/<script|<img src=x/);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });
});

describe("deleting photos in the app", () => {
  it("is all or nothing, and only for one's own", async () => {
    const { w, owner, ann, tokens } = await home();
    const [mine, hers] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.ann)];
    await owner("/albums", post({ albumName: "a", assetIds: [mine], albumUsers: [{ userId: uuidOf(ANN), role: "editor" }] }));
    expect((await ann<Msg>("/assets", del({ ids: [hers, mine], force: true }))).body.message).toBe("Not found or no asset.delete access");
    expect((await ann(`/assets/${hers}`)).body).toMatchObject({ isTrashed: false });
    expect((await ann("/assets", del({ ids: [hers] }))).status).toBe(204);
    expect((await ann(`/assets/${hers}`)).body).toMatchObject({ isTrashed: true });
    expect((await ann("/assets", del({ ids: [hers], force: true }))).status).toBe(204);
    expect((await ann(`/assets/${hers}`)).status).toBe(400);
  });
});

describe("a link that hides the details", () => {
  it("gives away no byte of an original, and no place", async () => {
    const { w, owner, nobody, tokens } = await home();
    const photo = await w.backUp("home", tokens.owner, { filename: "Home in Porto.jpg" }, placed());
    const link = (await owner<Link & { allowDownload: boolean; showMetadata: boolean }>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [photo], showMetadata: false, allowDownload: true }))).body;
    expect(link).toMatchObject({ showMetadata: false, allowDownload: false });

    /** Everything a visitor can ask for: what it answers, and whether it tells. */
    const look = async (key: string) => {
      const out: Record<string, number> = {};
      const told: string[] = [];
      const page = await gateway(new Request(`https://gw.test/s/home/share/${key}`), w.env as never);
      const asks: [string, Response][] = [["page", page]];
      for (const p of [`/shared-links/me`, `/assets/${photo}`, `/assets/${photo}/original`, `/assets/${photo}/thumbnail`, `/assets/${photo}/thumbnail?size=preview`, `/assets/${photo}/thumbnail?size=fullsize`, `/assets/${photo}/thumbnail?size=original`, `/assets/${photo}/video/playback`, "/timeline/buckets"]) asks.push([p.replace(photo, "x"), (await nobody(`${p}${p.includes("?") ? "&" : "?"}key=${key}`)).res]);
      for (const p of ["/download/archive", "/download/info"]) asks.push([p, (await nobody(`${p}?key=${key}`, post({ assetIds: [photo] }))).res]);
      for (const [name, res] of asks) {
        out[name] = res.status;
        // A place is 41.… or 40.…; the seconds of a time, "12:00:41.123Z", are none.
        if (/TellTale|Porto|(?<!\d:)4[01]\.\d{2,}|-8\.\d{2,}/.test(Buffer.from(await res.arrayBuffer()).toString("latin1"))) told.push(name);
      }
      return { out, told };
    };
    // Also before there is a preview, when the original would be all there is to show.
    expect((await look(link.key)).told).toEqual([]);
    expect((await look(link.key)).out["/assets/x/original"]).toBe(403);
    await w.run();
    const after = await look(link.key);
    expect(after.told).toEqual([]);
    expect(after.out).toMatchObject({ page: 200, "/shared-links/me": 200, "/assets/x": 200, "/assets/x/thumbnail": 200, "/assets/x/original": 403, "/download/archive": 403 });

    // The same photo by a link that shows them: the test would have noticed.
    const open = (await owner<Link>("/shared-links", post({ type: "INDIVIDUAL", assetIds: [photo] }))).body;
    expect((await look(open.key)).told).toEqual(expect.arrayContaining(["/assets/x", "/assets/x/original", "/download/archive"]));
    // Hidden later, it stops at once; and downloads cannot be turned on again by themselves.
    expect((await owner(`/shared-links/${open.id}`, { method: "PATCH", body: { showMetadata: false, allowDownload: true } })).body).toMatchObject({ showMetadata: false, allowDownload: false });
    expect((await look(open.key)).told).toEqual([]);
    expect((await owner(`/shared-links/${open.id}`, { method: "PATCH", body: { allowDownload: true } })).status).toBe(400);
  });
});

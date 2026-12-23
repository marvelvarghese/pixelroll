import { ADMIN, ANN, BEN, emailOf, immichWorld, OWNER, STRANGER, uuidOf } from "./immich-world";
import { OTHER_ORG, restoreGlobals } from "./hub-world";

// PXK-1: several servers in a workspace, each with its own libraries and people.

afterEach(restoreGlobals);

interface Server { id: string; name: string; access: string; libraryIds: string[]; libraries: { id: string; name: string | null }[]; canManage: boolean; members?: { userId: string; role: string; chosen: boolean; email: string | null }[]; devices?: number }

/** Two servers: the owner's own photos, and Ann's library, which the owner may add to. */
async function twoServers() {
  const w = await immichWorld();
  await w.connect();
  const [own, anns] = [await w.libraryOf(OWNER), await w.libraryOf(ANN)];
  await w.letIn(ANN, OWNER, "editor");
  const family = await w.createServer("family", { libraryIds: [own] });
  const club = await w.createServer("club", { libraryIds: [anns] });
  return { ...w, own, anns, family, club };
}

describe("several virtual servers in one workspace", () => {
  it("each show only their own libraries, in every way of asking", async () => {
    const w = await twoServers();
    const [f, c] = [await w.signIn(OWNER, w.family, "family"), await w.signIn(OWNER, w.club, "club")];
    const [mine, hers] = [await w.backUp("family", f), await w.backUp("club", c)];
    expect(await w.run()).toEqual([]);
    for (const [slug, token, here, there] of [["family", f, mine, hers], ["club", c, hers, mine]] as const) {
      expect((await w.app(slug, token, `/assets/${here}`)).status).toBe(200);
      for (const part of ["", "/thumbnail", "/original"]) expect((await w.app(slug, token, `/assets/${there}${part}`)).status).toBe(400);
      const bucket = await w.app<{ id: string[] }>(slug, token, "/timeline/bucket?timeBucket=2023-05-01");
      expect(bucket.body.id).toEqual([here]);
      expect((await w.app<{ count: number }[]>(slug, token, "/timeline/buckets")).body.map((b) => b.count)).toEqual([1]);
      const stream = await w.app<string>(slug, token, "/sync/stream", { method: "POST", body: { types: ["AssetsV2", "AssetExifsV1"] } });
      const lines = await stream.res.text();
      expect(lines).toContain(here);
      expect(lines).not.toContain(there);
    }
    // The same person's two sign-ins are two things: neither opens the other server.
    expect((await w.app("club", f, "/users/me")).status).toBe(401);
    expect((await w.app("family", c, "/users/me")).status).toBe(401);
  });

  it("may show the same library, and a photo added on one is on the other", async () => {
    const w = await twoServers();
    const both = await w.createServer("both", { libraryIds: [w.own, w.anns] });
    const [f, b] = [await w.signIn(OWNER, w.family, "family"), await w.signIn(OWNER, both, "both")];
    const id = await w.backUp("family", f);
    expect((await w.app("both", b, `/assets/${id}`)).status).toBe(200);
  });

  it("someone who may only look at a server's library cannot add to it", async () => {
    const w = await immichWorld();
    await w.connect();
    await w.letIn(ANN, BEN, "viewer");
    await w.letIn(ANN, OWNER, "viewer");
    const s = await w.createServer("club", { libraryIds: [await w.libraryOf(ANN)] });
    const ben = await w.signIn(BEN, s, "club");
    await expect(w.backUp("club", ben)).rejects.toThrow(/403/);
  });

  it("changes what a server shows, at once", async () => {
    const w = await twoServers();
    const token = await w.signIn(OWNER, w.family, "family");
    const id = await w.backUp("family", token);
    const r = await w.platform<Server>(OWNER, `/${w.family.id}`, "PATCH", { libraryIds: [w.anns] });
    expect(r.body.data.libraryIds).toEqual([w.anns]);
    expect((await w.app("family", token, `/assets/${id}`)).status).toBe(400);
  });

  it("takes only libraries the asker is in, or that are on it already", async () => {
    const w = await immichWorld();
    const [own, anns] = [await w.libraryOf(OWNER), await w.libraryOf(ANN)];
    const refused = await w.platform(OWNER, "", "POST", { name: "Club", libraryIds: [anns] });
    expect([refused.status, refused.body.error?.code]).toEqual([400, "library_not_in_workspace"]);
    const s = await w.createServer("home");
    // Ann signs in and has nothing here, so her own library is put on the server, for her alone.
    await w.passwordFor(ANN, s.id);
    const after = (await w.platform<Server>(OWNER, `/${s.id}`)).body.data;
    expect(new Set(after.libraryIds)).toEqual(new Set([own, anns]));
    expect(after.libraries.find((l) => l.id === anns)?.name).toBeNull();
    expect((await w.platform(OWNER, `/${s.id}`, "PATCH", { libraryIds: [own, anns] })).status).toBe(200);
    expect((await w.platform(OWNER, `/${s.id}`, "PATCH", { libraryIds: [own] })).status).toBe(200);
    expect((await w.platform(OWNER, `/${s.id}`, "PATCH", { libraryIds: [own, anns] })).status).toBe(400);
    expect((await w.platform(OWNER, `/${s.id}`, "PATCH", { libraryIds: [] })).status).toBe(400);
  });

  it("allows up to twenty", async () => {
    const w = await immichWorld();
    for (let i = 0; i < 20; i++) await w.createServer(`server-${i}`);
    const r = await w.platform(OWNER, "", "POST", { name: "One more" });
    expect([r.status, r.body.error?.code]).toEqual([409, "quota_exceeded"]);
  });
});

describe("who may use a server", () => {
  it("is everyone in the workspace, or the people chosen for it", async () => {
    const w = await immichWorld();
    const open = await w.createServer("open");
    const closed = await w.createServer("closed", { access: "members", members: [{ userId: ANN }] });
    await w.signIn(ANN, closed, "closed");
    await w.signIn(BEN, open, "open");
    const list = async (u: string) => (await w.platform<Server[]>(u, "")).body.data.map((s) => s.name);
    expect(await list(ANN)).toEqual(["open", "closed"]);
    expect(await list(BEN)).toEqual(["open"]);
    expect(await list(ADMIN)).toEqual(["open", "closed"]);
    // To Ben there is no such server, on any of its routes.
    for (const [path, method] of [["", "GET"], ["", "PATCH"], ["", "DELETE"], [":pause", "POST"], [":resume", "POST"], ["/sessions", "GET"], ["/app-passwords", "GET"], ["/app-passwords", "POST"], ["/oauth-codes", "POST"]] as const) {
      expect({ path, method, status: (await w.platform(BEN, `/${closed.id}${path}`, method, method === "GET" ? undefined : { name: "x" })).status }).toEqual({ path, method, status: 404 });
    }
    // An admin of the workspace manages it, and still is not one of its people.
    expect((await w.platform(ADMIN, `/${closed.id}`, "PATCH", { name: "Club" })).status).toBe(200);
    expect((await w.platform(ADMIN, `/${closed.id}/app-passwords`, "POST", {})).status).toBe(403);
    for (const [user, may] of [[ADMIN, false], [ANN, true], [OWNER, true]] as const) expect((await w.platform<{ canSignIn: boolean }>(user, `/${closed.id}`)).body.data.canSignIn).toBe(may);
    const seen = (await w.platform<Server>(OWNER, `/${closed.id}`)).body.data;
    expect(seen.members).toEqual([{ userId: OWNER, role: "admin", chosen: true, email: null }, { userId: ANN, role: "user", chosen: true, email: emailOf(ANN) }]);
    expect(seen.devices).toBe(1);
  });

  it("only owners and admins of the workspace make and change servers", async () => {
    const w = await immichWorld();
    const s = await w.createServer("home", {}, ADMIN);
    for (const user of [ANN, BEN]) {
      expect((await w.platform(user, "", "POST", { name: "Mine" })).status).toBe(403);
      expect((await w.platform(user, `/${s.id}`, "PATCH", { name: "Mine" })).status).toBe(403);
      expect((await w.platform(user, `/${s.id}`, "DELETE")).status).toBe(403);
      expect((await w.platform(user, `/${s.id}:pause`, "POST")).status).toBe(403);
      const seen = (await w.platform<Server>(user, `/${s.id}`)).body.data;
      expect([seen.canManage, seen.members, seen.devices]).toEqual([false, undefined, undefined]);
    }
    expect((await w.platform(STRANGER, "")).status).toBe(404);
    expect((await w.platform(STRANGER, `/${s.id}`)).status).toBe(404);
    // Someone of another workspace, with this server's id.
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    expect((await w.platform("usr_owner", `/${s.id}`, "GET", undefined, OTHER_ORG)).status).toBe(404);
  });

  it("someone taken off a server is out at once, and stays out until they sign in again", async () => {
    const w = await immichWorld();
    const s = await w.createServer("home", { access: "members", members: [{ userId: ANN }, { userId: BEN }] });
    const password = await w.passwordFor(ANN, s.id);
    const login = () => w.app<{ accessToken: string }>("home", null, "/auth/login", { method: "POST", body: { email: emailOf(ANN), password } });
    const ann = (await login()).body.accessToken;
    const ben = await w.signIn(BEN, s, "home");
    expect((await w.app("home", ann, "/users/me")).body.id).toBe(uuidOf(ANN));
    await w.platform(OWNER, `/${s.id}`, "PATCH", { members: [{ userId: BEN }] });
    expect((await w.app("home", ann, "/users/me")).status).toBe(401);
    expect((await login()).status).toBe(401);
    expect((await w.app("home", ben, "/users/me")).status).toBe(200);
    await w.platform(OWNER, `/${s.id}`, "PATCH", { members: [{ userId: BEN }, { userId: ANN }] });
    expect((await w.app("home", ann, "/users/me")).status).toBe(401);
    expect((await login()).status).toBe(401);
    // Closing a server to all but its people puts out the rest.
    const open = await w.createServer("open");
    const guest = await w.signIn(ANN, open, "open");
    await w.platform(OWNER, `/${open.id}`, "PATCH", { access: "members" });
    expect((await w.app("open", guest, "/users/me")).status).toBe(401);
  });

  it("someone who leaves the workspace is out at once; a membership service that is down signs nobody out", async () => {
    const w = await immichWorld();
    const s = await w.createServer("home");
    const ann = await w.signIn(ANN, s, "home");
    const password = await w.passwordFor(BEN, s.id);
    w.state.membershipDown = true;
    expect((await w.app("home", ann, "/users/me")).status).toBe(503);
    expect((await w.app("home", null, "/auth/login", { method: "POST", body: { email: emailOf(BEN), password } })).status).toBe(503);
    w.state.membershipDown = false;
    expect((await w.app("home", ann, "/users/me")).status).toBe(200);
    w.roles.delete(ANN);
    w.roles.delete(BEN);
    expect((await w.app("home", ann, "/users/me")).status).toBe(401);
    expect((await w.app("home", null, "/auth/login", { method: "POST", body: { email: emailOf(BEN), password } })).status).toBe(401);
  });

  it("cannot be someone outside the workspace", async () => {
    const w = await immichWorld();
    const s = await w.createServer("home");
    const r = await w.platform(OWNER, `/${s.id}`, "PATCH", { members: [{ userId: STRANGER }] });
    expect(r.status).toBe(404);
    expect((await w.platform(OWNER, `/${s.id}`, "PATCH", { members: [{ userId: ANN, role: "king" }] })).status).toBe(400);
    expect((await w.platform(OWNER, `/${s.id}`, "PATCH", {})).status).toBe(400);
  });
});

describe("a request about some libraries only (x-photos-libraries)", () => {
  it("leaves out everything else, even a person's own, in every photos route", async () => {
    const w = await immichWorld();
    await w.connect();
    await w.letIn(ANN, OWNER, "editor");
    const [own, anns] = [await w.libraryOf(OWNER), await w.libraryOf(ANN)];
    const put = async (lib: string) => (await w.native<{ asset: { id: string } }>(OWNER, `/libraries/${lib}/assets`, { method: "POST", body: w.photo() as never, headers: { "content-type": "image/jpeg", "x-pixelroll-taken-at": "2023-05-01T10:00:00Z" } })).asset.id;
    const [a, b, c] = [await put(own), await put(anns), await put(anns)];
    const mixed = await w.native<{ id: string }>(OWNER, "/albums", { method: "POST", body: JSON.stringify({ name: "Mixed", assetIds: [a, b] }) });
    const elsewhere = await w.native<{ id: string }>(OWNER, "/albums", { method: "POST", body: JSON.stringify({ name: "Elsewhere", assetIds: [b] }) });
    const empty = await w.native<{ id: string }>(OWNER, "/albums", { method: "POST", body: JSON.stringify({ name: "Empty" }) });
    for (const [assetId, text] of [[a, "here"], [b, "not here"]]) await w.native(OWNER, `/albums/${mixed.id}/activities`, { method: "POST", body: JSON.stringify({ kind: "comment", assetId, text }) });
    await w.native(OWNER, "/assets:trash", { method: "POST", body: JSON.stringify({ assetIds: [c] }) });

    const scope = { "x-photos-libraries": own };
    const get = <T>(path: string, init: RequestInit = {}) => w.native<T>(OWNER, path, { ...init, headers: { ...scope, ...(init.headers as Record<string, string>) } });
    const status = async (path: string, init: RequestInit = {}) => (await w.photos(path, { ...init, actor: OWNER, headers: scope })).status;
    const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

    expect((await get<{ id: string }[]>("/search", post({}))).map((x) => x.id)).toEqual([a]);
    expect(await status(`/assets/${b}`)).toBe(404);
    expect(await status(`/assets/${b}/original`)).toBe(404);
    expect(await status(`/libraries/${anns}/buckets`)).toBe(404);
    expect((await get<{ count: number }[]>("/timeline/buckets")).map((x) => x.count)).toEqual([1]);
    expect((await get<{ name: string }[]>("/albums")).map((x) => x.name).sort()).toEqual(["Empty", "Mixed"]);
    expect(await status(`/albums/${elsewhere.id}`)).toBe(404);
    expect(await get(`/albums/${empty.id}`)).toMatchObject({ assetCount: 0 });
    expect(await get(`/albums/${mixed.id}`)).toMatchObject({ assetCount: 1, coverAssetId: a });
    expect((await get<{ id: string }[]>(`/albums/${mixed.id}/assets`)).map((x) => x.id)).toEqual([a]);
    expect((await get<{ text: string }[]>(`/albums/${mixed.id}/activities`)).map((x) => x.text)).toEqual(["here"]);
    expect(await get(`/albums/${mixed.id}/activities:count`)).toEqual({ likes: 0, comments: 1 });
    expect(await get("/trash")).toEqual([]);
    expect(await get("/trash:empty", { method: "POST" })).toMatchObject({ changed: 0 });
    expect(await get("/statistics")).toMatchObject({ timeline: { total: 1 }, trash: { total: 0 } });
    expect(await get("/assets:update", post({ assetIds: [a, b], favourite: true }))).toMatchObject({ refused: [b] });
    expect(await get("/assets:trash", post({ assetIds: [b] }))).toEqual({ changed: [], refused: [b] });
    expect(await status("/downloads:archive", post({ assetIds: [b] }))).toBe(404);
    const feed = await get<{ changes: { kind: string; op: string; id?: string; assetId?: string }[] }>("/changes?since=0&limit=1000");
    expect(feed.changes.filter((x) => x.op === "upsert").flatMap((x) => (x.kind === "asset" ? [x.id] : x.kind === "album_asset" ? [x.assetId] : []))).not.toContain(b);

    // It narrows only: a library that is not theirs, or nonsense, shows nothing.
    for (const bad of [await w.libraryOf(BEN), "", "x,y"]) {
      expect((await w.native<unknown[]>(OWNER, "/search", { ...post({}), headers: { "x-photos-libraries": bad } }))).toEqual([]);
    }
    // And nobody is put in a library, or given one, because a request was about others.
    const before = await w.native<{ libraries: unknown[] }>(OWNER, "/tenants/current");
    await w.photos("/tenants/current", { actor: OWNER, headers: { "x-photos-libraries": "" } });
    expect((await w.native<{ libraries: unknown[] }>(OWNER, "/tenants/current")).libraries).toEqual(before.libraries);
  });
});

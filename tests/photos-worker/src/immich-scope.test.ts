import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { aiPeople, aiResults, contextForTenant, indexScope } from "@saas/photos-db";
import { exifSegment, jpeg, sof } from "../../media/src/build";
import { ADMIN, ANN, BEN, emailOf, immichWorld, OWNER, STRANGER, uuidOf } from "./immich-world";
import { route } from "@photos-worker/router";
import { ORG, OTHER_ORG, restoreGlobals } from "./hub-world";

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

  it("gives no ticket for another library's photo, and is not asked when someone leaves the workspace", async () => {
    const w = await immichWorld();
    await w.connect();
    await w.letIn(ANN, OWNER, "editor");
    const [own, anns] = [await w.libraryOf(OWNER), await w.libraryOf(ANN)];
    let n = 0;
    const put = async (lib: string) => (await w.native<{ asset: { id: string } }>(OWNER, `/libraries/${lib}/assets`, { method: "POST", body: jpeg(exifSegment({ 0x0131: { ascii: `t${++n}` } }), sof(4000, 3000)) as never, headers: { "content-type": "image/jpeg" } })).asset.id;
    const [here, there] = [await put(own), await put(anns)];
    await w.run();
    const send = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
    const album = (await w.native<{ id: string }>(OWNER, "/albums", send({ name: "Both", assetIds: [here, there] }))).id;
    const visitor = async (path: string, init: RequestInit = {}) => (await route(new Request(`https://p/v1/public/photos/shares/${path}`, init), w.env as never)).json() as Promise<{ data: { pass: string; files: { assetId: string; ticket: string }[]; refused: { assetId: string }[] } }>;
    for (const what of [{ albumId: album }, { assetIds: [here, there] }]) {
      const { key } = await w.native<{ key: string }>(OWNER, "/shared-links", send({ ...what, password: "tiger lily" }));
      const { pass } = (await visitor(`${key}:unlock`, send({ password: "tiger lily" }))).data;
      const tickets = async (scope?: string) => (await visitor(`${key}:tickets`, { ...send({ files: [here, there].map((assetId) => ({ assetId, part: "thumbnail" })) }), headers: { "x-share-pass": pass, ...(scope ? { "x-photos-libraries": scope } : {}) } })).data;
      const [all, some] = [await tickets(), await tickets(own)];
      expect([all.files.map((f) => f.assetId), all.refused]).toEqual([[here, there], []]);
      expect([some.files.map((f) => f.assetId), some.refused.map((f) => f.assetId)]).toEqual([[here], [there]]);
      // Nor does one got without the scope open it with the scope.
      const file = await route(new Request(`https://p/v1/public/photos/shares/${key}/assets/${there}/thumbnail?ticket=${all.files[1]!.ticket}`, { headers: { "x-photos-libraries": own } }), w.env as never);
      expect(file.status).toBe(404);
    }
    // Leaving is about the whole workspace, whatever libraries a request names.
    const res = await route(new Request(`https://p/v1/internal/organizations/${ORG}/members/${OWNER}:ended`, { method: "POST", headers: { "x-internal-actor": "membership-worker", "x-photos-libraries": own } }), w.env as never);
    expect(((await res.json()) as { data: unknown }).data).toEqual({ links: 2, partners: 0, albums: 0, libraries: 1, ownAlbums: 0 });
  });

  it("leaves another library's photo out of every route there is", async () => {
    const w = await immichWorld();
    await w.connect();
    await w.letIn(ANN, OWNER, "editor");
    const [own, anns] = [await w.libraryOf(OWNER), await w.libraryOf(ANN)];
    const send = (body: unknown, method = "POST"): RequestInit => ({ method, body: JSON.stringify(body) });
    const make = <T extends { id: string }>(path: string, body: unknown) => w.native<T>(OWNER, path, send(body)).then((x) => x.id);
    // Two photos of the owner's with everything a photo can have; only the second is in the other library.
    const day = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    let n = 0;
    const put = async (lib: string, name: string, place: { lat: number; lon: number }) => {
      const file = jpeg(exifSegment({ 0x010f: { ascii: `${name}Cam ${++n}` }, 0x0110: { ascii: `${name}Model` } }), sof(4000, 3000));
      const { asset } = await w.native<{ asset: { id: string } }>(OWNER, `/libraries/${lib}/assets`, { method: "POST", body: file as never, headers: { "content-type": "image/jpeg", "x-pixelroll-filename": `${name}.jpg`, "x-pixelroll-taken-at": `${day}T10:00:00Z` } });
      await w.native(OWNER, "/assets:update", send({ assetIds: [asset.id], place, description: `${name} words`, rating: 4 }));
      return asset.id;
    };
    const [a, b, c, d] = [await put(own, "Hither", { lat: 41.15, lon: -8.61 }), await put(anns, "Yonder", { lat: 27.7, lon: 85.32 }), await put(anns, "Yonder", { lat: 27.7, lon: 85.32 }), await put(own, "Hither", { lat: 41.15, lon: -8.61 })];
    const e = await put(anns, "Yonder", { lat: 27.7, lon: 85.32 });
    const gone = await put(anns, "Yonder", { lat: 27.7, lon: 85.32 });
    await w.native(OWNER, "/assets:trash", send({ assetIds: [gone] }));
    await w.run();
    const ctx = (await contextForTenant(w.env as never, w.tenantId, OWNER))!;
    const s = indexScope(w.env as never, ctx);
    const [people, results] = [aiPeople(w.env as never, ctx), aiResults(w.env as never, ctx)];
    const known: Record<string, { person: string; face: string }> = {};
    for (const [lib, id, name] of [[own, a, "Hither"], [anns, b, "Yonder"]] as const) {
      await results.run(await people.saveFacesStatements({ libraryId: lib, assetId: id, modelId: "m", imageWidth: 100, imageHeight: 100, faces: [{ x1: 1, y1: 1, x2: 40, y2: 40, score: 0.9, embedding: "" }] }, 1));
      const person = await people.create(lib, { name: `${name} person`, birthDate: null, hidden: false, favourite: false, color: null }, 1);
      const face = (await people.facesOf(id))[0]!.id;
      await people.assign(lib, [face], person, 1);
      known[id] = { person, face };
      await results.run(results.saveStatements({ libraryId: lib, assetId: id, task: "ocr", modelId: "m", connectionId: "aic_1", body: `sign ${name}`, tags: [] }, 1));
    }
    for (const [lib, id] of [[own, a], [anns, b]] as const) {
      await s.atomically([s.upsertStatement("photos_asset_folder", ["asset_id"], { asset_id: id, library_id: lib, folder: id === a ? "Hither/x" : "Yonder/x" })]);
      await s.atomically([s.upsertStatement("photos_job", ["asset_id", "kind"], { asset_id: id, kind: "pipeline", library_id: lib, state: "failed", attempts: 1, reason: "x", updated_at: 1 })]);
    }
    const tag = await make("/tags", { name: "Trip" });
    await w.native(OWNER, "/tags:assign", send({ tagIds: [tag], assetIds: [a, b] }));
    const [mixed, far] = [await make("/albums", { name: "Mixed", assetIds: [a, b] }), await make("/albums", { name: "Far", assetIds: [b] })];
    const [half, farStack] = [await make("/stacks", { assetIds: [d, c, e], primaryAssetId: c }), await make("/stacks", { assetIds: [b, await put(anns, "Yonder", { lat: 27.7, lon: 85.32 })] })];
    const link = await make("/shared-links", { assetIds: [a, b] });
    await make("/shared-links", { assetIds: [b] });
    const remark = await make(`/albums/${mixed}/activities`, { kind: "comment", assetId: b, text: "Yonder remark" });
    await w.native(OWNER, `/memories/${day}`, send({ saved: true }, "PATCH"));
    // Files on their way: too large for one request, and in a folder that a phone fills.
    const upload = (await w.native<{ upload: { id: string } }>(OWNER, `/libraries/${anns}/uploads`, send({ filename: "Yonder.mp4", sizeBytes: 200 * 1024 * 1024, checksum: "b".repeat(40) }))).upload.id;
    const [{ id: con }] = (await w.control.prepare("SELECT id FROM storage_connection").all<{ id: string }>()).results as [{ id: string }];
    const camera = await make("/camera-folders", { connectionId: con, folder: "Yonder roll", libraryId: anns });
    // An import into the other library: its folder and the names of its files.
    const brought = "imp_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    await s.insert("photos_import", { id: brought, library_id: anns, user_id: OWNER, kind: "folder", source: JSON.stringify({ connectionId: con, folder: "Yonder box/" }), state: "done", phase: "done", credential_ref: null, created_at: 1, updated_at: 1 });
    await s.insert("photos_import_item", { import_id: brought, ref: "1", name: "Yonder box/1.jpg", size_bytes: 1, state: "added", asset_id: b, updated_at: 1 });
    const month = day.slice(0, 7);
    const P = known[b]!;

    /** By the router's own names: what to ask of each route. A string says why there is nothing to ask. */
    const asks: Record<string, [string, RequestInit?][] | string> = {
      TENANTS_RE: [["/tenants", send({})]], TENANT_CURRENT_RE: [["/tenants/current"]],
      UPLOADS_START_RE: "adds a file; refused below", UPLOADS_RE: [["/uploads"]], UPLOAD_RE: [[`/uploads/${upload}`]], UPLOAD_LINKS_RE: "adds a file; refused below", UPLOAD_CONTENT_RE: "adds a file; refused below", UPLOAD_COMPLETE_RE: "adds a file; refused below",
      CAMERA_FOLDERS_RE: [["/camera-folders"]], CAMERA_FOLDER_RE: "takes a folder off; refused below",
      LIBRARY_IMPORTS_RE: "adds files; refused below", LIBRARY_CHECK_RE: "asks another server; refused below", IMPORT_SOURCES_RE: "no photos", IMPORT_CONNECT_RE: "a sign-in, no photos",
      IMPORTS_RE: [["/imports"]], IMPORT_RE: [[`/imports/${brought}`]], IMPORT_ITEMS_RE: [[`/imports/${brought}/items`]], IMPORT_ACT_RE: "changes photos; refused below",
      ASSETS_RE: "adds a file; refused below", BUCKETS_RE: [[`/libraries/${anns}/buckets`]], BUCKET_RE: [[`/libraries/${anns}/buckets/${month}`]],
      REPLACE_RE: "changes a file; refused below", ASSET_RE: ["", "/thumbnail", "/preview", "/full", "/original"].map((x) => [`/assets/${b}${x}`]), PICTURE_EDIT_RE: [[`/assets/${b}/edit`], [`/assets/${b}/edit`, { method: "PUT", body: "x", headers: { "content-type": "image/jpeg" } }], [`/assets/${b}/edit?revision=1`, { method: "DELETE" }]],
      LIBRARIES_RE: "makes a library; refused below", ENCRYPTION_RE: "a library's key; refused below", ENCRYPTED_STILL_RE: "adds a file; refused below", LIBRARY_RE: "changes a library; refused below", LIBRARY_MEMBERS_RE: [[`/libraries/${anns}/members`]], LIBRARY_MEMBER_RE: "changes people; refused below",
      TIMELINE_RE: [["/timeline/buckets"]], TIMELINE_BUCKET_RE: [[`/timeline/buckets/${month}`]],
      ALBUMS_RE: [["/albums"]], ALBUM_RE: [[`/albums/${mixed}`], [`/albums/${far}`]], ALBUM_ASSETS_RE: [[`/albums/${mixed}/assets`], [`/albums/${far}/assets`]], ALBUM_REMOVE_RE: "changes an album; refused below", ALBUM_MEMBER_RE: "people of an album, no photos",
      ACTIVITIES_RE: [[`/albums/${mixed}/activities`]], ACTIVITY_COUNT_RE: [[`/albums/${mixed}/activities:count?asset=${b}`]], ACTIVITY_RE: "changes; refused below",
      PARTNERS_RE: "people, no photos", PARTNER_RE: "people, no photos",
      LINKS_RE: [["/shared-links?assets=true"]], LINK_RE: [[`/shared-links/${link}`]], LINK_ASSETS_RE: "changes a link; refused below", LINK_RENEW_RE: "a new key, no photos",
      SEARCH_RE: [{}, { query: "Yonder" }, { query: "Trip" }, { make: "YonderCam 2" }, { tagIds: [tag] }, { personIds: [P.person] }, { textInPhoto: "sign" }, { albumIds: [mixed] }, { country: "NP" }, { assetIds: [b] }, { full: true }, { trashed: true }, { trashed: "any" }, { whose: "mine", trashed: "any" }, { leftBehind: false, visibility: "unlocked" }, { whose: "mine", by: "size" }, { rating: 4 }, { description: "Yonder" }, { filename: "Yonder" }, { box: "85,27,86,28" }].map((x) => ["/search", send(x)]),
      SEARCH_AS_RE: [["/search:count", send({})], ["/search:count", send({ personIds: [P.person] })], ["/search:months", send({ trashed: "any" })], ["/search:markers", send({})], ...["make", "model", "city", "country"].map((field): [string, RequestInit] => ["/search:values", send({ field })])],
      REVERSE_RE: "a town by its place, no photos", FOLDER_PATHS_RE: [["/folders:paths"]], USAGE_RE: "is for the scope itself; checked below",
      UPDATE_RE: "changes photos; refused below", TAGS_RE: "a person's own words, no photos", TAG_RE: "a person's own words, no photos", TAGS_ASSIGN_RE: "changes photos; refused below",
      STACKS_RE: [["/stacks"]], STACK_RE: [[`/stacks/${half}`], [`/stacks/${farStack}`]], STACKS_REMOVE_RE: "changes photos; refused below",
      MEMORIES_RE: [[`/memories?date=${new Date().toISOString().slice(0, 10)}`]], MEMORIES_SAVED_RE: [["/memories:saved"]], MEMORY_RE: "a day's own marks, no photos",
      CLEANUP_RE: "offers old screenshots; checked in tidy.test.ts", KEEP_RE: "changes photos; refused below", TRIPS_RE: "takes fifteen photos away from home; checked in tidy.test.ts", TRIP_RE: "as TRIPS_RE", TRIP_ANSWER_RE: "days that were answered for, no photos",
      SUGGEST_RE: ["make", "model", "city", "country"].map((f) => [`/search/suggestions?field=${f}`]), MARKERS_RE: [["/map/markers"]], CLUSTERS_RE: [["/map/clusters?zoom=3"]], PLACES_RE: [["/places"], ["/places?country=NP"]], STATS_RE: [["/statistics"]],
      FOLDERS_RE: [[`/libraries/${anns}/folders`]], TRASH_ACT_RE: "changes photos; refused below", TRASH_RE: [["/trash"]], TRASH_ALL_RE: "changes photos; checked below",
      PLAN_RE: [["/downloads:plan", send({ assetIds: [b] })], ["/downloads:plan", send({ albumId: mixed })]], ARCHIVE_RE: [["/downloads:archive", send({ assetIds: [b] })]], INSPECT_RE: "reads the file it is given",
      JOBS_RE: [["/jobs"]], JOBS_RETRY_RE: "changes; checked below",
      FEED_RE: [["/changes?since=0&limit=500"], ["/changes?since=0&limit=500&detail=true"]], FEED_ACK_RE: "a number", CHANGES_RE: [[`/libraries/${anns}/changes`]], VIEW_RE: [[`/libraries/${anns}/assets:view?ids=${b}`]], VIEW_ANY_RE: [["/assets:view", send({ assetIds: [a, b] })]], PROVE_RE: [["/assets:prove", send({ assetIds: [a, b] })]],
      CHECK_RE: "answers for one library; refused below", CURSORS_RE: "a number", FEATURE_OFF_RE: "nothing",
      "/ai/providers": "no photos", "/ai/connections": "no photos", "/ai/connections/(aic)": "no photos", "/ai/connections/(aic):(probe)": "no photos",
      "/libraries/${LIB}/ai": [[`/libraries/${anns}/ai`]], "/libraries/${LIB}/ai:reindex": "starts work; refused below", "/libraries/${LIB}/ai/results": [[`/libraries/${anns}/ai/results`]], "/libraries/${LIB}/ai/search": [[`/libraries/${anns}/ai/search?q=sign`]],
      "/assets/(ast)/ai": [[`/assets/${b}/ai`]], "/libraries/${LIB}/people": [[`/libraries/${anns}/people`]], "/libraries/${LIB}/people:changes": [[`/libraries/${anns}/people:changes?entity=person`], [`/libraries/${anns}/people:changes?entity=face`]],
      "/people/${PER}": [[`/people/${P.person}`]], "/people/${PER}:merge": "changes; refused below", "/people/${PER}/assets": [[`/people/${P.person}/assets`]], "/people/${PER}/thumbnail": [[`/people/${P.person}/thumbnail`]], "/assets/(ast)/faces": [[`/assets/${b}/faces`]], "/faces/(fac)": "changes; refused below",
    };
    // Every route is in the list above: one that is new has to be thought about here.
    const src = (f: string) => fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../apps/photos-worker/src", f), "utf8");
    const routes = [...src("router.ts").matchAll(/\[(\w+_RE), \["/g)].map((m) => m[1]!);
    const ai = [...src("ai/routes.ts").matchAll(/^ {2}\[at\([`"](.+?)[`"]\), \{/gm)].map((m) => m[1]!.replace(/\((aic|ast|fac)_[^)]*\)/, "($1)"));
    expect([routes.length > 50, ai.length > 15]).toEqual([true, true]);
    expect(new Set([...routes, ...ai])).toEqual(new Set(Object.keys(asks)));

    /** What an answer says of the other library's photos: their ids and words, or counts that only they explain. */
    const secret = new RegExp(`Yonder|Kathmandu|"NP"|${[b, c, e, gone, P.person, P.face, upload, camera, brought].join("|")}`);
    const ask = async (path: string, init: RequestInit = {}, scope?: string) => {
      const res = await w.photos(path, { ...init, actor: OWNER, headers: { ...(init.headers as Record<string, string>), ...(scope === undefined ? {} : { "x-photos-libraries": scope }) } });
      return { status: res.status, text: Buffer.from(await res.arrayBuffer()).toString("latin1") };
    };
    const told: string[] = [];
    const blind: string[] = [];
    for (const [route, list] of Object.entries(asks)) {
      if (typeof list === "string") continue;
      for (const [p, init] of list) {
        const name = `${route} ${p.replace(/[a-z]{3}_[0-9A-Z]{26}/g, (x) => x.slice(0, 3))} ${typeof init?.body === "string" ? init.body.slice(0, 60) : ""}`;
        const [open, shut] = [await ask(p, init), await ask(p, init, own)];
        if (secret.test(shut.text)) told.push(name);
        // Asked without the scope it does tell, or has another answer: or this test would show nothing.
        if (!secret.test(open.text) && open.text.replace(/req_\w+|"requestId":"[^"]*"/g, "") === shut.text.replace(/req_\w+|"requestId":"[^"]*"/g, "")) blind.push(name);
      }
    }
    expect({ told, blind }).toEqual({ told: [], blind: [] });

    // What changes something is refused, and changes nothing.
    const before = await s.select("photos_asset", { library_id: anns });
    for (const [p, init] of [
      [`/libraries/${anns}/assets`, { method: "POST", body: w.photo() as never }], [`/assets/${b}/original`, { method: "PUT", body: w.photo() as never }], [`/libraries/${anns}/members/${ADMIN}`, send({ role: "viewer" }, "PUT")],
      ["/stacks", send({ assetIds: [a, b] })], [`/stacks/${farStack}`, { method: "DELETE" }], [`/stacks/${half}`, send({ primaryAssetId: c }, "PATCH")], ["/shared-links", send({ assetIds: [b] })],
      [`/albums/${mixed}/activities/${remark}`, { method: "DELETE" }], [`/libraries/${anns}/assets:check`, send({ checksums: ["a".repeat(40)] })], [`/libraries/${anns}/ai:reindex`, send({})], [`/people/${P.person}:merge`, send({ ids: [known[a]!.person] })], [`/faces/${P.face}`, send({ personId: null }, "PUT")], [`/people/${P.person}`, { method: "DELETE" }],
    ] as [string, RequestInit][]) expect([p, init.method, (await ask(p, init, own)).status >= 400]).toEqual([p, init.method, true]);
    // An upload of theirs to the other library is not there, however it is asked, and stays as it was; so does the folder.
    const draft = { "upload-draft-interop-version": "8", "upload-complete": "?0" };
    const bytes = { method: "PUT", body: w.photo() as never };
    for (const [p, init] of [
      [`/libraries/${anns}/uploads`, send({ filename: "x.mp4", sizeBytes: 200 * 1024 * 1024 })], [`/libraries/${anns}/assets`, { method: "POST", headers: { ...draft, "upload-length": "9999999", "content-type": "video/mp4" } }],
      [`/uploads/${upload}/links`, send({ parts: [1] })], [`/uploads/${upload}/content?offset=0`, bytes], [`/uploads/${upload}:complete`, send({})], [`/uploads/${upload}`, { method: "DELETE" }],
      [`/uploads/${upload}`, { method: "HEAD", headers: draft }], [`/uploads/${upload}`, { method: "PATCH", body: w.photo() as never, headers: { ...draft, "upload-offset": "0", "content-type": "application/partial-upload" } }], [`/uploads/${upload}`, { method: "DELETE", headers: draft }],
      ["/camera-folders", send({ connectionId: con, folder: "Another", libraryId: anns })], [`/camera-folders/${camera}`, { method: "DELETE" }],
      [`/libraries/${anns}/imports`, send({ kind: "folder", connectionId: con, folder: "Another" })], [`/libraries/${anns}/imports:check`, send({ kind: "immich", url: "https://photos.example.com", apiKey: "k".repeat(20) })],
      ...["cancel", "resume", "undo"].map((act) => [`/imports/${brought}:${act}`, send({})]),
    ] as [string, RequestInit][]) expect([p, init.method, (await ask(p, init, own)).status]).toEqual([p, init.method, 404]);
    expect((await w.control.prepare("SELECT id, state FROM photos_upload").all()).results).toEqual([{ id: upload, state: "open" }]);
    expect((await w.control.prepare("SELECT id FROM photos_camera_folder").all()).results).toEqual([{ id: camera }]);
    expect([(await ask(`/uploads/${upload}`, { method: "HEAD", headers: draft }, anns)).status, (await ask(`/uploads/${upload}`, { method: "DELETE" }, anns)).status, (await ask(`/camera-folders/${camera}`, { method: "DELETE" }, anns)).status]).toEqual([204, 200, 200]);
    for (const [p, body] of [["/tags:assign", { tagIds: [tag], assetIds: [c] }], ["/tags:unassign", { tagIds: [tag], assetIds: [b] }], ["/assets:update", { assetIds: [b], favourite: true }], ["/assets:trash", { assetIds: [b] }], ["/cleanup:keep", { assetIds: [b], keep: true }], ["/assets:restore", { assetIds: [gone] }], ["/assets:delete", { assetIds: [gone] }], ["/stacks:remove", { assetIds: [b] }], [`/albums/${mixed}/assets:remove`, { assetIds: [b] }], [`/shared-links/${link}/assets:remove`, { assetIds: [b] }], ["/trash:empty", {}], ["/trash:restore", {}], ["/jobs:retry", {}]] as const) await ask(p, send(body), own);
    expect(await s.select("photos_asset", { library_id: anns })).toEqual(before);
    // Their own library, where the request is about the other: not found, and otherwise theirs to change.
    const rename = send({ name: "Renamed" }, "PATCH");
    expect([(await ask(`/libraries/${own}`, rename, anns)).status, (await ask(`/libraries/${own}`, rename)).status]).toEqual([404, 200]);
    const key = { keyId: "0".repeat(16), keyCheck: "0".repeat(32), kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt: btoa("0".repeat(16)) }, wrappedKey: btoa("0".repeat(60)) };
    const why = async (path: string, init: RequestInit, scope?: string) => ((x) => [x.status, (JSON.parse(x.text) as { error: { message: string } }).error.message])(await ask(path, init, scope));
    // Not encrypted, both; only without the limit is that said.
    for (const init of [{}, send(key, "PUT")]) expect(await why(`/libraries/${own}/encryption`, init, anns)).toEqual([404, "No such library"]);
    expect((await why(`/libraries/${own}/encryption`, {}))[1]).not.toBe("No such library");
    const picture = { method: "PUT", body: w.photo() as never };
    expect([(await ask(`/assets/${a}/encrypted/thumbnail?width=9&height=9`, picture, anns)).status, (await ask(`/assets/${a}/encrypted/thumbnail?width=9&height=9`, picture)).status]).toEqual([404, 409]);
    expect([(await ask("/libraries", send({ name: "More" }), own)).status, (await ask("/libraries", send({ name: "More" }))).status]).toEqual([403, 201]);
    // A stack over both: taken apart here, it stays together there.
    expect((await ask(`/stacks/${half}`, { method: "DELETE" }, own)).status).toBe(200);
    expect(await Promise.all([d, c, e].map((x) => s.count("photos_stack_asset", { asset_id: x })))).toEqual([0, 1, 1]);
    expect([await s.count("photos_asset_tag", { asset_id: c }), await s.count("photos_asset_tag", { asset_id: b }), await s.count("photos_stack_asset", { asset_id: b }), await s.count("photos_album_asset", { asset_id: b }), await s.count("photos_job", { asset_id: b, state: "failed" })]).toEqual([0, 1, 1, 2, 1]);
    expect((await w.native<{ assetIds?: string[] }[]>(OWNER, "/shared-links?assets=true")).map((l) => l.assetIds?.includes(b))).toEqual([true, true]);
    expect((await ask("/server-usage", {}, own)).text).toContain(`"photos":2`);
  });
});

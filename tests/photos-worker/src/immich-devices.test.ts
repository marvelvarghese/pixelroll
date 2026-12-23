import { IMMICH_OPERATIONS } from "@saas/contracts/immich-operations";
import { route as gateway } from "@immich-gateway-worker/router";
import { served } from "@immich-gateway-worker/immich/surface";
import { ANN, BEN, emailOf, immichWorld, OWNER, uuidOf } from "./immich-world";
import { ORG, OTHER_ORG, pass, restoreGlobals } from "./hub-world";

// PXK-2: pausing, deleting, ending a device, and API keys, each at once.

afterEach(restoreGlobals);

async function home() {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer("home");
  const owner = await w.signIn(OWNER, server, "home");
  return { ...w, server, owner };
}
type Device = { id: string; current: boolean; appVersion: string | null; deviceType: string; deviceOS: string; isPendingSyncReset: boolean; expiresAt?: string };
type Key = { id: string; secret: string; permissions: string[] };

describe("pause, resume and delete", () => {
  it("a paused server answers 503 at the next request while the others go on, and comes back with its devices", async () => {
    const w = await home();
    const other = await w.createServer("other");
    const there = await w.signIn(OWNER, other, "other");
    const key = (await w.app<Key>("home", w.owner, "/api-keys", { method: "POST", body: { permissions: ["all"] } })).body.secret;
    await w.platform(OWNER, `/${w.server.id}:pause`, "POST");
    for (const [token, headers] of [[w.owner, {}], [null, { "x-api-key": key }], [null, {}]] as const) {
      const r = await w.app<{ message: string }>("home", token, "/users/me", { headers });
      expect([r.status, r.body.message]).toEqual([503, expect.stringMatching(/paused/)]);
    }
    expect((await w.app("home", null, "/auth/login", { method: "POST", body: { email: "x@y.z", password: "x" } })).status).toBe(503);
    expect((await w.platform(OWNER, `/${w.server.id}/oauth-codes`, "POST", { redirectUri: "app.immich:///oauth-callback" })).status).toBe(409);
    expect((await w.app("other", there, "/users/me")).status).toBe(200);
    await w.platform(OWNER, `/${w.server.id}:resume`, "POST");
    expect((await w.app("home", w.owner, "/users/me")).status).toBe(200);
  });

  it("deleting a server ends everything that opened it and leaves every photo, album and library", async () => {
    const w = await home();
    const photo = await w.backUp("home", w.owner);
    const album = await w.native<{ id: string }>(OWNER, "/albums", { method: "POST", body: JSON.stringify({ name: "Kept" }) });
    const password = await w.passwordFor(OWNER, w.server.id);
    const key = (await w.app<Key>("home", w.owner, "/api-keys", { method: "POST", body: { permissions: ["all"] } })).body.secret;
    const before = await w.native<{ libraries: unknown[] }>(OWNER, "/tenants/current");
    const files = w.s3.objects.size;
    expect((await w.platform(OWNER, `/${w.server.id}`, "DELETE")).status).toBe(200);
    expect((await w.app("home", w.owner, "/users/me")).status).toBe(404);
    // The name is free again, and nothing from the old server opens the new one.
    await w.createServer("home");
    expect((await w.app("home", w.owner, "/users/me")).status).toBe(401);
    expect((await w.app("home", null, "/users/me", { headers: { "x-api-key": key } })).status).toBe(401);
    expect((await w.app("home", null, "/auth/login", { method: "POST", body: { email: "p1@example.com", password } })).status).toBe(401);
    for (const t of ["immich_session", "immich_session_device", "immich_api_key", "immich_app_password", "immich_oauth_code", "immich_user"]) {
      expect({ t, n: (await w.control.prepare(`SELECT count(*) AS n FROM ${t} WHERE server_id = ?`).bind(w.server.id).first<{ n: number }>())!.n }).toEqual({ t, n: 0 });
    }
    expect((await w.native<{ libraries: unknown[] }>(OWNER, "/tenants/current")).libraries).toEqual(before.libraries);
    expect((await w.native<unknown[]>(OWNER, "/search", { method: "POST", body: "{}" }))).toHaveLength(1);
    expect(await w.native(OWNER, `/albums/${album.id}`)).toMatchObject({ name: "Kept" });
    expect(w.s3.objects.size).toBe(files);
    expect(photo).toBeTruthy();
  });

  it("each is in the audit log, with no secret", async () => {
    const w = await home();
    await w.app("home", w.owner, "/api-keys", { method: "POST", body: { permissions: ["asset.read"] } });
    await w.platform(OWNER, `/${w.server.id}`, "PATCH", { name: "Ours" });
    await w.platform(OWNER, `/${w.server.id}:pause`, "POST");
    await w.platform(OWNER, `/${w.server.id}:pause`, "POST");
    await w.platform(OWNER, `/${w.server.id}:resume`, "POST");
    const [device] = (await w.platform<{ id: string }[]>(OWNER, `/${w.server.id}/sessions`)).body.data;
    await w.platform(OWNER, `/${w.server.id}/sessions/${device!.id}`, "DELETE");
    await w.platform(OWNER, `/${w.server.id}`, "DELETE");
    const log = (await w.events()).filter((e) => e.type.startsWith("immich."));
    expect(log.map((e) => e.type)).toEqual(["immich.server.created", "immich.session.created", "immich.api_key.created", "immich.server.updated", "immich.server.paused", "immich.server.resumed", "immich.session.revoked", "immich.server.deleted"]);
    expect(new Set(log.map((e) => e.actor_id))).toEqual(new Set([OWNER]));
    expect(JSON.stringify(log)).not.toContain(w.owner);
  });
});

describe("devices", () => {
  it("are listed with what they say they are, and end one by one or all but this one", async () => {
    const w = await home();
    const phone = { "user-agent": "immich-android/4.0.1", devicemodel: "Pixel 9", devicetype: "Android" };
    await w.app("home", w.owner, "/users/me", { headers: phone });
    const second = await w.signIn(OWNER, w.server, "home");
    const list = (await w.app<Device[]>("home", w.owner, "/sessions")).body;
    expect(list).toHaveLength(2);
    expect(list.find((d) => d.current)).toMatchObject({ appVersion: "4.0.1", deviceOS: "Android", isPendingSyncReset: false });
    const other = list.find((d) => !d.current)!;
    expect((await w.app<Device>("home", w.owner, `/sessions/${other.id}`, { method: "PATCH", body: { isPendingSyncReset: true } })).body.isPendingSyncReset).toBe(true);
    expect((await w.app("home", w.owner, `/sessions/${other.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await w.app("home", second, "/users/me")).status).toBe(401);
    const more = [await w.signIn(OWNER, w.server, "home"), await w.signIn(OWNER, w.server, "home")];
    const ann = await w.signIn(ANN, w.server, "home");
    expect((await w.app("home", w.owner, "/sessions", { method: "DELETE" })).status).toBe(204);
    for (const t of more) expect((await w.app("home", t, "/users/me")).status).toBe(401);
    for (const t of [w.owner, ann]) expect((await w.app("home", t, "/users/me")).status).toBe(200);
  });

  it("a manager ends anyone's; anyone else sees and ends only their own", async () => {
    const w = await home();
    const [ann, ben] = [await w.signIn(ANN, w.server, "home"), await w.signIn(BEN, w.server, "home")];
    const all = (await w.platform<{ id: string; userId: string; email: string }[]>(OWNER, `/${w.server.id}/sessions`)).body.data;
    expect(new Set(all.map((s) => s.userId))).toEqual(new Set([OWNER, ANN, BEN]));
    const annsDevice = all.find((s) => s.userId === ANN)!;
    expect((await w.platform<{ userId: string }[]>(BEN, `/${w.server.id}/sessions`)).body.data.map((s) => s.userId)).toEqual([BEN]);
    expect((await w.platform(BEN, `/${w.server.id}/sessions/${annsDevice.id}`, "DELETE")).status).toBe(404);
    const [shown] = (await w.app<Device[]>("home", ann, "/sessions")).body;
    expect((await w.app("home", ben, `/sessions/${shown!.id}`, { method: "DELETE" })).status).toBe(400);
    expect((await w.app("home", ben, `/sessions/${shown!.id}`, { method: "PATCH", body: { isPendingSyncReset: true } })).status).toBe(400);
    expect((await w.app("home", ann, "/users/me")).status).toBe(200);
    // Nor does the id open it through another server that both are on.
    const other = await w.createServer("other");
    expect((await w.platform(OWNER, `/${other.id}/sessions/${annsDevice.id}`, "DELETE")).status).toBe(404);
    expect((await w.platform(OWNER, `/${w.server.id}/sessions/${annsDevice.id}`, "DELETE")).status).toBe(200);
    expect((await w.app("home", ann, "/users/me")).status).toBe(401);
  });

  it("a session made by another ends with it, or when its time is up", async () => {
    const w = await home();
    const make = async (body: object) => (await w.app<{ token: string }>("home", w.owner, "/sessions", { method: "POST", body })).body.token;
    const [cast, short] = [await make({ deviceType: "Chromecast" }), await make({ duration: 60 })];
    for (const t of [cast, short]) expect((await w.app("home", t, "/users/me")).status).toBe(200);
    pass(61_000);
    expect((await w.app("home", short, "/users/me")).status).toBe(401);
    expect((await w.app("home", cast, "/users/me")).status).toBe(200);
    await w.app("home", w.owner, "/auth/logout", { method: "POST" });
    expect((await w.app("home", cast, "/users/me")).status).toBe(401);
  });

  it("a browser's cookie is not taken from a page elsewhere", async () => {
    const w = await home();
    const cookie = `immich_access_token=${w.owner}`;
    expect((await w.app("home", null, "/users/me", { headers: { cookie, origin: "https://evil.test" } })).status).toBe(200);
    expect((await w.app("home", null, "/sessions", { method: "DELETE", headers: { cookie, origin: "https://evil.test" } })).status).toBe(403);
    expect((await w.app("home", null, "/sessions", { method: "DELETE", headers: { cookie, "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await w.app("home", null, "/sessions", { method: "DELETE", headers: { cookie, origin: "https://gw.test" } })).status).toBe(204);
  });
});

describe("API keys", () => {
  it("do what they were given and no more, on their own server, until they are deleted", async () => {
    const w = await home();
    const other = await w.createServer("other");
    const make = async (permissions: string[]) => (await w.app<Key>("home", w.owner, "/api-keys", { method: "POST", body: { name: "k", permissions } })).body;
    const as = (secret: string, path: string, init: Parameters<typeof w.app>[3] = {}, slug = "home") => w.app<{ message: string; id: string }>(slug, null, path, { ...init, headers: { "x-api-key": secret } });
    const [all, reader] = [await make(["all"]), await make(["user.read", "apiKey.create"])];
    expect((await as(all.secret, "/users/me")).body.id).toBe(uuidOf(OWNER));
    expect((await as(reader.secret, "/users/me")).status).toBe(200);
    const refused = await as(reader.secret, "/timeline/buckets");
    expect([refused.status, refused.body.message]).toEqual([403, "Missing required permission: asset.read"]);
    // What asks for no permission by name needs a key for everything, unless any key will do.
    expect((await as(reader.secret, "/auth/logout", { method: "POST" })).status).toBe(403);
    expect((await as(reader.secret, "/api-keys/me")).body.id).toBe(reader.id);
    expect((await as(reader.secret, "/api-keys", { method: "POST", body: { permissions: ["all"] } })).status).toBe(400);
    expect((await as(reader.secret, "/api-keys", { method: "POST", body: { permissions: ["user.read"] } })).status).toBe(201);
    // A key is not a device: it has nowhere to keep how far it has read.
    expect((await as(all.secret, "/sync/stream", { method: "POST", body: { types: ["AssetsV2"] } })).status).toBe(403);
    expect((await as(all.secret, "/users/me", {}, "other")).status).toBe(401);
    const ann = await w.signIn(ANN, w.server, "home");
    for (const [method, path] of [["GET", ""], ["PATCH", ""], ["DELETE", ""], ["POST", "/rotate"]]) expect((await w.app("home", ann, `/api-keys/${all.id}${path}`, { method: method!, ...(method === "GET" ? {} : { body: { name: "mine" } }) })).status).toBe(400);
    const turned = (await w.app<Key>("home", w.owner, `/api-keys/${all.id}/rotate`, { method: "POST" })).body;
    expect((await as(all.secret, "/users/me")).status).toBe(401);
    expect((await as(turned.secret, "/users/me")).status).toBe(200);
    expect((await w.app("home", w.owner, `/api-keys/${all.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await as(turned.secret, "/users/me")).status).toBe(401);
    expect(other.id).toBeTruthy();
  });

  it("are made in the console too, for oneself only, and end when their person is put off the server", async () => {
    const w = await home();
    const made = await w.platform<Key>(ANN, `/${w.server.id}/api-keys`, "POST", { name: "immich-go" });
    expect(made.status).toBe(201);
    const use = () => w.app("home", null, "/users/me", { headers: { "x-api-key": made.body.data.secret } });
    expect((await use()).body).toMatchObject({ id: uuidOf(ANN), email: "p3@example.com" });
    expect((await w.platform<unknown[]>(OWNER, `/${w.server.id}/api-keys`)).body.data).toEqual([]);
    expect(JSON.stringify((await w.platform<unknown[]>(ANN, `/${w.server.id}/api-keys`)).body.data)).not.toContain(made.body.data.secret);
    expect((await w.platform(OWNER, `/${w.server.id}/api-keys/${made.body.data.id}`, "DELETE")).status).toBe(404);
    expect((await w.platform(ANN, `/${w.server.id}/api-keys`, "POST", { permissions: ["everything"] })).status).toBe(400);
    await w.platform(OWNER, `/${w.server.id}`, "PATCH", { access: "members" });
    expect((await use()).status).toBe(401);
  });
});

describe("every operation served", () => {
  it("refuses someone who is not signed in, unless the pinned API opens it to anyone", async () => {
    const w = await home();
    const open: string[] = [];
    for (const name of served()) {
      const [method, path] = name.split(" ") as [string, string];
      const r = await w.app("home", null, path.replace(/\{[^}]+\}/g, "00000000-0000-0000-0000-000000000000"), { method, ...(method === "GET" ? {} : { body: {} }) });
      if (r.status !== 401) open.push(name);
    }
    expect(open.filter((n) => IMMICH_OPERATIONS[n]!.need !== "public")).toEqual(["GET /server/about"]);
  });

  it("refuses an admin's operation to anyone else", async () => {
    const w = await home();
    const ann = await w.signIn(ANN, w.server, "home");
    for (const name of served().filter((n) => IMMICH_OPERATIONS[n]!.admin)) {
      const [method, path] = name.split(" ") as [string, string];
      expect({ name, status: (await w.app("home", ann, path.replace(/\{[^}]+\}/g, "x"), { method, ...(method === "GET" ? {} : { body: {} }) })).status }).toEqual({ name, status: 403 });
    }
  });
});

describe("someone who leaves the workspace", () => {
  const ORG_PATH = (org: string, user: string) => `/v1/internal/organizations/${org}/members/${user}:ended`;
  const call = (w: Awaited<ReturnType<typeof home>>, user: string, over: { host?: string; headers?: Record<string, string>; method?: string; org?: string } = {}) =>
    gateway(new Request(`https://${over.host ?? "immich-gateway.internal"}${ORG_PATH(over.org ?? ORG, user)}`, { method: over.method ?? "POST", headers: over.headers ?? { "x-internal-actor": "membership-worker", "x-request-id": "req_1" } }), w.env as never);

  it("comes back to nothing they had: no device, password, key, or place on a server for chosen people", async () => {
    const w = await home();
    const chosen = await w.createServer("chosen", { access: "members", members: [{ userId: ANN, role: "user" }] });
    const ann = await w.signIn(ANN, w.server, "home");
    const there = await w.signIn(ANN, chosen, "chosen");
    const password = await w.passwordFor(ANN, w.server.id);
    const key = (await w.app<Key>("home", ann, "/api-keys", { method: "POST", body: { permissions: ["all"] } })).body.secret;
    const photo = await w.backUp("home", ann);
    await w.app("home", ann, "/sync/stream", { method: "POST", body: { types: ["AssetsV2"] } });
    const works = async () => [
      (await w.app("home", ann, "/users/me")).status, (await w.app("chosen", there, "/users/me")).status, (await w.app("home", null, "/users/me", { headers: { "x-api-key": key } })).status,
      (await w.app("home", null, "/auth/login", { method: "POST", body: { email: emailOf(ANN), password } })).status,
    ];
    expect(await works()).toEqual([200, 200, 200, 201]);
    const left = async (t: string) => (await w.control.prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = ?`).bind(ANN).first<{ n: number }>())!.n;
    for (const t of ["immich_session", "immich_session_device", "immich_sync_ack", "immich_api_key", "immich_app_password", "immich_server_member"]) expect([t, (await left(t)) > 0]).toEqual([t, true]);
    const role = w.roles.get(ANN)!;
    w.roles.delete(ANN);
    expect(await works()).toEqual([401, 401, 401, 401]);
    // Without the call, all of it would work again.
    const done = await call(w, ANN);
    expect([done.status, ((await done.json()) as { data: object }).data]).toEqual([200, { sessions: 3, appPasswords: expect.any(Number), apiKeys: 1, servers: 1 }]);
    w.roles.set(ANN, role);
    expect(await works()).toEqual([401, 401, 401, 401]);
    for (const t of ["immich_session", "immich_session_device", "immich_sync_ack", "immich_api_key", "immich_app_password", "immich_oauth_code", "immich_server_member"]) {
      expect([t, await left(t)]).toEqual([t, 0]);
    }
    // Again, it does no harm; nobody else lost anything, and she signs in anew to her own photos.
    expect((await call(w, ANN)).status).toBe(200);
    expect((await w.app("home", w.owner, "/users/me")).status).toBe(200);
    expect((await w.app("home", await w.signIn(ANN, w.server, "home"), `/assets/${photo}`)).status).toBe(200);
    expect((await w.platform(ANN, `/${chosen.id}/app-passwords`, "POST", {})).status).toBeGreaterThanOrEqual(400);
  });

  it("is membership-worker's to say, over its binding, of its own workspace", async () => {
    const w = await home();
    const from = { "x-internal-actor": "membership-worker" };
    for (const over of [{ host: "gw.test" }, { headers: {} }, { headers: { "x-internal-actor": "api-edge" } }, { headers: { ...from, "x-actor-subject-id": OWNER } }]) expect([over, (await call(w, OWNER, over)).status]).toEqual([over, 404]);
    expect((await call(w, OWNER, { method: "GET", headers: from })).status).toBe(405);
    expect((await call(w, OWNER, { org: OTHER_ORG })).status).toBe(200); // Photos is not set up there: nothing to end
    expect((await w.app("home", w.owner, "/users/me")).status).toBe(200);
  });
});

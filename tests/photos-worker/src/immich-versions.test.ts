import pin from "../../../tooling/immich/pin.json";
import { contextForTenant, controlScope } from "@saas/photos-db";
import { PINNED } from "@immich-gateway-worker/immich/versions";
import { restoreGlobals } from "./hub-world";
import { immichWorld, OWNER } from "./immich-world";

// PXK-13: an app of another major is told so where it shows it, keeps backing
// up, and is never signed out.

afterEach(restoreGlobals);

const app = (v: string, os = "android") => ({ "user-agent": `immich-${os}/${v}` });

/** The app's own check at v4.0.1 (lib/utils/version_compatibility.dart). */
const warns = (server: number, own: number) => own < server || own > server + 1;

async function home() {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer("home");
  const token = await w.signIn(OWNER, server, "home");
  const as = async (v: string | null, path: string, init: { method?: string; body?: unknown } = {}) => w.app<{ major: number; message: string }>("home", token, path, { ...init, headers: v ? app(v) : {} });
  return { w, server, token, as };
}

describe("an app of another version", () => {
  it("is what the pin says", () => {
    expect(`v${PINNED.major}.${PINNED.minor}.${PINNED.patch}`).toBe(pin.tag);
  });

  it("is what every server says, also one made under an older pin", async () => {
    const { w, server } = await home();
    await controlScope(w.env as never, (await contextForTenant(w.env as never, w.tenantId, "test"))!).update("immich_server", { id: server.id }, { app_major_pinned: "v3.4.3" });
    expect((await w.platform<{ appVersion: string }>(OWNER, `/${server.id}`)).body.data.appVersion).toBe(pin.tag);
  });

  it("one ahead, or behind, warns on its sign-in page", async () => {
    const { as } = await home();
    for (const own of [3, 5, 6, 9]) expect([own, warns((await as(`${own}.0.0`, "/server/version")).body.major, own)]).toEqual([own, true]);
    for (const v of ["4.0.1", "4.7.0", null]) expect((await as(v, "/server/version")).body).toMatchObject({ major: 4, minor: 0, patch: 1 });
  });

  it("gets a message instead of broken screens, and is not signed out", async () => {
    const { as } = await home();
    for (const [path, method, body] of [["/sync/stream", "POST", { types: ["AssetsV2"] }], ["/albums"], ["/search/metadata", "POST", {}], ["/timeline/buckets"], ["/auth/login", "POST", {}], ["/oauth/authorize", "POST", {}]] as const) {
      const r = await as("5.0.0", path, { method: method ?? "GET", ...(body ? { body } : {}) });
      expect([path, r.status]).toEqual([path, 400]);
      expect(r.body.message).toContain("version 5");
    }
    expect((await as("3.9.2", "/albums")).body.message).toContain("Update it to version 4");
    expect((await as("5.0.0", "/auth/validateToken", { method: "POST" })).body).toEqual({ authStatus: true });
    expect((await as("5.0.0", "/users/me")).status).toBe(200);
    // Nothing has changed for the right one, and for what is no app.
    for (const v of ["4.0.1", "4.99.0", null]) expect((await as(v, "/albums")).status).toBe(200);
  });

  it("goes on backing up", async () => {
    const { w, token } = await home();
    const f = new FormData();
    for (const [k, v] of Object.entries({ fileCreatedAt: "2023-05-01T10:00:00.000Z", fileModifiedAt: "2023-05-01T10:00:00.000Z" })) f.set(k, v);
    f.set("assetData", new File([w.photo() as never], "a.jpg", { type: "image/jpeg" }));
    expect((await w.app("home", token, "/assets", { method: "POST", body: f, headers: app("5.1.0", "ios") })).status).toBe(201);
    expect((await w.app("home", token, "/assets/bulk-upload-check", { method: "POST", body: { assets: [] }, headers: app("5.1.0", "ios") })).status).toBe(200);
  });

  it("is let in where it has been tried", async () => {
    const { w, as } = await home();
    Object.assign(w.env, { ALSO_APP_MAJORS: "5, 7" });
    expect((await as("5.0.0", "/albums")).status).toBe(200);
    expect((await as("5.0.0", "/server/version")).body).toMatchObject({ major: 4 });
    expect((await as("6.0.0", "/albums")).status).toBe(400);
  });
});

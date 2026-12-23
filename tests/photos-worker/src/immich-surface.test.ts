import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { controlScope, createTenant, newId } from "@saas/photos-db";
import { route } from "@immich-gateway-worker/router";
import { d1 } from "./d1-sqlite";

async function world(state: "active" | "paused" = "active") {
  const env = {
    ENVIRONMENT: "t",
    DB_CONTROL: d1(photosControlManifest),
    DB_IDX_00: d1(photosIndexManifest),
    DB_IDX_01: d1(photosIndexManifest),
    DB_IDX_02: d1(photosIndexManifest),
    DB_IDX_03: d1(photosIndexManifest),
  };
  const ctx = await createTenant(env, { id: newId("ten"), orgId: "org_a", projectId: "default", actorId: "u", now: 1 });
  await controlScope(env, ctx).insert("immich_server", {
    id: newId("ims"), name: "Home", slug: "home", hostname: "home", state, app_major_pinned: "v4.0.1", created_by: "u", created_at: 1, updated_at: 1,
  });
  return (path: string, init: RequestInit = {}) => route(new Request(`https://gw.test${path}`, init), env as never);
}

const body = async (r: Response) => (await r.json()) as Record<string, unknown>;

describe("Immich surface", () => {
  it("answers the app's ping at /s/<slug>/api/server/ping, with no sign-in", async () => {
    const call = await world();
    const r = await call("/s/home/api/server/ping");
    expect(r.status).toBe(200);
    expect(await body(r)).toEqual({ res: "pong" });
  });

  it("answers Immich-shaped errors: an unknown server, an unknown route", async () => {
    const call = await world();
    const nobody = await call("/s/nobody/api/server/ping");
    expect(nobody.status).toBe(404);
    expect(await body(nobody)).toEqual({ message: "No such server" });
    const nope = await call("/s/home/api/does/not/exist");
    expect(await body(nope)).toEqual({ message: "Cannot GET /api/does/not/exist" });
  });

  it("answers 503 for a paused server", async () => {
    const call = await world("paused");
    const r = await call("/s/home/api/server/ping");
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("3600");
    expect(await body(r)).toEqual({ message: "This server is paused. Ask its owner to resume it." });
  });

  // What the app does with a typed address (mobile/lib/services/api.service.dart,
  // the same in v4.0.0 and v4.0.1): it asks for .well-known/immich, and without
  // an answer keeps the address as typed. Only its ping adds `/api` by itself.
  it.each(["https://gw.test/s/home", "https://gw.test/s/home/", "https://gw.test/s/home/api"])("the app finds the API from %s", async (typed) => {
    const call = await world();
    const get = (url: string) => call(new URL(url).pathname);
    let endpoint = typed.replace(/\/+$/, "");
    const found = await get(`${endpoint}/.well-known/immich`);
    if (found.status === 200) {
      const said = String(((await found.json()) as { api: { endpoint: string } }).api.endpoint);
      endpoint = (said.startsWith("/") ? endpoint + said : said).replace(/\/+$/, "");
    }
    expect(await body(await get(`${endpoint.endsWith("/api") ? endpoint : `${endpoint}/api`}/server/ping`))).toEqual({ res: "pong" });
    expect(await body(await get(`${endpoint}/server/version`))).toMatchObject({ major: 4 });
    expect((await call(`${new URL(endpoint).pathname}/auth/login`, { method: "POST", body: "{}" })).status).toBe(400);
  });

  // Immich's CLI (packages/cli/src/utils.ts) resolves both against the address
  // it is given, so a bare `/api` would send it to the host's root.
  it.each(["https://gw.test/s/home/", "https://gw.test/s/home/api"])("Immich's CLI finds the API from %s", async (typed) => {
    const call = await world();
    const said = (await body(await call(new URL(".well-known/immich", typed).pathname))) as { api: { endpoint: string } };
    expect(new URL(said.api.endpoint, typed).href).toBe("https://gw.test/s/home/api");
  });

  it("has no /.well-known/immich for a server that is not there, and nothing else outside /api", async () => {
    const call = await world();
    expect((await call("/s/nobody/.well-known/immich")).status).toBe(404);
    expect((await call("/s/home/.well-known/immich", { method: "POST" })).status).toBe(404);
    expect((await call("/s/home/other")).status).toBe(404);
  });

  it("keeps the platform routes behind the edge", async () => {
    const call = await world();
    expect((await call("/v1/organizations/org_a/immich-servers")).status).toBe(404);
  });
});

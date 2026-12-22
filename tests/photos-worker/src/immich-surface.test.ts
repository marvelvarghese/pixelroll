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
    expect(await body(nobody)).toMatchObject({ statusCode: 404, error: "Not Found" });
    const nope = await call("/s/home/api/does/not/exist");
    expect(await body(nope)).toEqual({ message: "Cannot GET /api/does/not/exist", error: "Not Found", statusCode: 404 });
  });

  it("answers 503 for a paused server", async () => {
    const call = await world("paused");
    const r = await call("/s/home/api/server/ping");
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("3600");
    expect(await body(r)).toMatchObject({ statusCode: 503 });
  });

  it("has no /.well-known/immich (the app then uses <address>/api) and nothing outside /api", async () => {
    const call = await world();
    expect((await call("/s/home/.well-known/immich")).status).toBe(404);
    expect((await call("/s/home/other")).status).toBe(404);
  });

  it("keeps the platform routes behind the edge", async () => {
    const call = await world();
    expect((await call("/v1/organizations/org_a/immich-servers")).status).toBe(404);
  });
});

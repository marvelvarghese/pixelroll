import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { controlScope, createTenant, immichServerBySlug, newId } from "@saas/photos-db";
import { route } from "@immich-gateway-worker/router";
import { slugFrom } from "@immich-gateway-worker/servers";
import { d1 } from "./d1-sqlite";

const ORGS = { a: "org_588df0a755204f96a6bf0da326e9daa0", b: "org_00000000000000000000000000000002" };
const membership = {
  fetch: async (_u: string, init?: RequestInit) => {
    const { orgId } = JSON.parse(String(init?.body)) as { orgId: string };
    return Response.json({ data: { memberships: [{ kind: "role_assignment", role: "owner", scope: { kind: "organization", orgId } }] } });
  },
} as unknown as Fetcher;

async function world() {
  const env = {
    ENVIRONMENT: "t",
    PUBLIC_GATEWAY_URL: "https://gw.test",
    DB_CONTROL: d1(photosControlManifest),
    DB_IDX_00: d1(photosIndexManifest),
    DB_IDX_01: d1(photosIndexManifest),
    DB_IDX_02: d1(photosIndexManifest),
    DB_IDX_03: d1(photosIndexManifest),
    MEMBERSHIP_WORKER: membership,
  };
  for (const [k, org] of Object.entries(ORGS)) {
    const ctx = await createTenant(env, { id: newId("ten"), orgId: org, projectId: "default", actorId: `usr_${k}`, now: 1 });
    const library = newId("lib");
    await controlScope(env, ctx).insert("photos_library", { id: library, name: "Photos", created_at: 1 });
    await controlScope(env, ctx).insert("photos_library_member", { library_id: library, user_id: "usr_1", role: "owner" });
  }
  const call = (org: string, path: string, init: RequestInit = {}) =>
    route(new Request(`https://immich-gateway.internal/v1/organizations/${org}${path}`, { ...init, headers: { "x-actor-subject-id": "usr_1", "content-type": "application/json" } }), env as never);
  return { env, call };
}
const data = async <T>(r: Response) => ((await r.json()) as { data: T }).data;

describe("virtual Immich servers", () => {
  it("creates one with every library, at /s/<slug>, pinned to the probed app version", async () => {
    const { call } = await world();
    const r = await call(ORGS.a, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "Family Photos" }) });
    expect(r.status).toBe(201);
    const s = await data<{ slug: string; url: string; appVersion: string; libraryIds: string[]; state: string }>(r);
    expect(s).toMatchObject({ slug: "family-photos", url: "https://gw.test/s/family-photos", appVersion: "v4.0.1", state: "active" });
    expect(s.libraryIds).toHaveLength(1);
    expect(await data<unknown[]>(await call(ORGS.a, "/immich-servers"))).toHaveLength(1);
  });

  it("ignores actor headers on the public address: platform routes answer only over api-edge's binding", async () => {
    const { env } = await world();
    const id = "/ims_01JFQ8Y0Z2K5N7R9T1V3X5Z7B9";
    const one = (prefix: string) => `${prefix}_01JFQ8Y0Z2K5N7R9T1V3X5Z7B9`;
    const paths = ["", id, `${id}:pause`, `${id}:resume`, `${id}/sessions`, `${id}/sessions/${one("iss")}`, `${id}/app-passwords`, `${id}/app-passwords/${one("iap")}`, `${id}/oauth-codes`, `${id}/api-keys`, `${id}/api-keys/${one("iak")}`, `${id}/custom-hostname`];
    // Over the binding, but from nobody.
    for (const path of paths) expect([path, (await route(new Request(`https://immich-gateway.internal/v1/organizations/${ORGS.a}/immich-servers${path}`), env as never)).status]).toEqual([path, 401]);
    for (const path of paths) {
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        const r = await route(
          new Request(`https://gw.test/v1/organizations/${ORGS.a}/immich-servers${path}`, {
            method,
            headers: { "x-actor-subject-id": "usr_1", "x-actor-email": "me@example.com", authorization: "Bearer a-phones-own", "content-type": "application/json" },
            ...(method === "GET" ? {} : { body: JSON.stringify({ name: "Mine" }) }),
          }),
          env as never,
        );
        expect({ path, method, status: r.status }).toEqual({ path, method, status: 404 });
        expect(((await r.json()) as { error: { message: string } }).error.message).toMatch(/^Route not found/);
      }
    }
  });

  it("takes a slug only once across workspaces", async () => {
    const { call } = await world();
    await call(ORGS.a, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home", slug: "home" }) });
    expect((await call(ORGS.a, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "Two" }) })).status).toBe(201);
    const taken = await call(ORGS.b, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home", slug: "home" }) });
    expect(taken.status).toBe(409);
    expect(((await taken.json()) as { error: { code: string } }).error.code).toBe("hostname_taken");
  });

  it("refuses bad or reserved slugs and foreign libraries", async () => {
    const { call } = await world();
    expect((await call(ORGS.a, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "x", slug: "A B" }) })).status).toBe(400);
    expect((await call(ORGS.a, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "x", slug: "api" }) })).status).toBe(400);
    expect((await call(ORGS.a, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "x", libraryIds: ["lib_01JFQ8Y0Z2K5N7R9T1V3X5Z7B9"] }) })).status).toBe(400);
  });

  it("pauses, resumes, renames and deletes, freeing the slug and keeping the photos", async () => {
    const { env, call } = await world();
    const s = await data<{ id: string }>(await call(ORGS.a, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home", slug: "home" }) }));
    expect((await data<{ state: string }>(await call(ORGS.a, `/immich-servers/${s.id}:pause`, { method: "POST" }))).state).toBe("paused");
    expect((await data<{ state: string }>(await call(ORGS.a, `/immich-servers/${s.id}:resume`, { method: "POST" }))).state).toBe("active");
    expect((await data<{ name: string }>(await call(ORGS.a, `/immich-servers/${s.id}`, { method: "PATCH", body: JSON.stringify({ name: "Our home" }) }))).name).toBe("Our home");
    const before = (await immichServerBySlug(env, "home", "x"))!;
    expect((await call(ORGS.a, `/immich-servers/${s.id}`, { method: "DELETE" })).status).toBe(200);
    expect(await controlScope(env, before.ctx).count("photos_library")).toBe(1);
    expect(await immichServerBySlug(env, "home", "x")).toBeNull();
    expect((await call(ORGS.a, `/immich-servers/${s.id}`)).status).toBe(404);
    expect((await call(ORGS.b, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home", slug: "home" }) })).status).toBe(201);
  });

  it("lists sessions and revokes one, and never shows a token", async () => {
    const { env, call } = await world();
    const s = await data<{ id: string }>(await call(ORGS.a, "/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home" }) }));
    const found = (await immichServerBySlug(env, "home", "x"))!;
    const iss = newId("iss");
    await controlScope(env, found.ctx).insert("immich_session", { id: iss, server_id: s.id, user_id: "usr_1", token_hash: "h".repeat(64), device_type: "iOS", last_seen_at: 2, created_at: 2 });
    const list = await data<Record<string, unknown>[]>(await call(ORGS.a, `/immich-servers/${s.id}/sessions`));
    expect(list).toEqual([expect.objectContaining({ id: iss, deviceType: "iOS" })]);
    expect(JSON.stringify(list)).not.toContain("hhhh");
    expect((await call(ORGS.a, `/immich-servers/${s.id}/sessions/${iss}`, { method: "DELETE" })).status).toBe(200);
    expect(await data<unknown[]>(await call(ORGS.a, `/immich-servers/${s.id}/sessions`))).toEqual([]);
  });

  it("derives a slug from a name", () => {
    expect(slugFrom("Family Photos!")).toBe("family-photos");
    expect(slugFrom("  Ünïcode  Trip 2024 ")).toBe("unicode-trip-2024");
  });
});

import { hostnameOf } from "@immich-gateway-worker/hostnames";
import { ANN, immichWorld, OWNER } from "./immich-world";
import { createSqlExecutor } from "@saas/db/d1";
import { closeAccount } from "@saas/db/erasure";
import { ORG, orgUuid, OTHER_ORG, pass, restoreGlobals } from "./hub-world";

// PXK-3: a server at a hostname its owner has. Cloudflare is a fake here, made
// from its documentation; a real zone is open for the owner.

afterEach(restoreGlobals);
const DAY = 86_400_000;

interface Wire { hostname: string; state: string; records: { type: string; name: string; value: string }[]; problem: string | null }

async function saas(on = true) {
  const w = await immichWorld();
  if (on) Object.assign(w.env, { IMMICH_HOSTNAMES_ZONE_ID: "zone1", IMMICH_HOSTNAMES_TOKEN: "cf-token", IMMICH_HOSTNAMES_TARGET: "servers.pixelroll.app", SERVERS_DOMAIN: "pixelroll.app" });
  const names = new Map<string, { id: string; hostname: string; status: string; ssl: { status: string } }>();
  const calls: string[] = [];
  const cf = { down: false };
  const rest = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname !== "api.cloudflare.com") return rest(input, init);
    calls.push(`${init?.method} ${url.pathname}`);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer cf-token");
    if (cf.down) return Response.json({ success: false }, { status: 500 });
    const id = /custom_hostnames\/(.+)$/.exec(url.pathname)?.[1];
    if (init?.method === "POST") {
      const { hostname } = JSON.parse(String(init.body)) as { hostname: string };
      if ([...names.values()].some((n) => n.hostname === hostname)) return Response.json({ success: false }, { status: 409 });
      const n = { id: `cf-${names.size + calls.length}`, hostname, status: "pending", ssl: { status: "initializing" } };
      names.set(n.id, n);
      return Response.json({ success: true, result: { ...n, ownership_verification: { type: "txt", name: `_cf-custom-hostname.${hostname}`, value: "proof" }, verification_errors: ["custom hostname does not CNAME to this zone."] } }, { status: 201 });
    }
    const n = names.get(id ?? "");
    if (!n) return Response.json({ success: false }, { status: 404 });
    if (init?.method === "DELETE") return names.delete(n.id), Response.json({ id: n.id });
    return Response.json({ success: true, result: n });
  }) as typeof fetch;
  const at = async (host: string, path: string, headers: Record<string, string> = {}) => {
    const { route } = await import("@immich-gateway-worker/router");
    return route(new Request(`https://${host}${path}`, { headers }), w.env as never);
  };
  const prove = (hostname: string) => {
    for (const n of names.values()) if (n.hostname === hostname) Object.assign(n, { status: "active", ssl: { status: "active" } });
  };
  const put = (id: string, hostname: string, by = OWNER) => w.platform<Wire>(by, `/${id}/custom-hostname`, "PUT", { hostname });
  return { ...w, names, calls, cf, at, prove, put };
}

describe("custom hostnames", () => {
  it("are off, and call nobody, until they are configured", async () => {
    const w = await saas(false);
    const s = await w.createServer("home");
    const r = await w.put(s.id, "photos.family.org");
    expect([r.status, r.body.error?.code]).toEqual([409, "feature_off"]);
    expect((await w.platform(OWNER, `/${s.id}/custom-hostname`)).body.data).toBeNull();
    expect((await w.platform<{ customHostnames: boolean; url: string }>(OWNER, `/${s.id}`)).body.data).toMatchObject({ customHostnames: false, url: "https://gw.test/s/home" });
    expect((await w.at("photos.family.org", "/api/server/ping")).status).toBe(404);
    await w.platform(OWNER, `/${s.id}`, "DELETE");
    expect(w.calls).toEqual([]);
  });

  it("show the records to make, and are served only once both the name and its certificate are active", async () => {
    const w = await saas();
    const s = await w.createServer("home");
    const token = await w.signIn(OWNER, s, "home");
    const made = await w.put(s.id, "Photos.Family.org.");
    expect(made.status).toBe(201);
    expect(made.body.data).toEqual({
      hostname: "photos.family.org", state: "pending", problem: "custom hostname does not CNAME to this zone.",
      records: [{ type: "CNAME", name: "photos.family.org", value: "servers.pixelroll.app" }, { type: "TXT", name: "_cf-custom-hostname.photos.family.org", value: "proof" }],
    });
    expect((await w.at("photos.family.org", "/api/server/ping")).status).toBe(404);
    [...w.names.values()][0]!.status = "active";
    expect((await w.platform<Wire>(OWNER, `/${s.id}/custom-hostname`)).body.data.state).toBe("pending");
    expect((await w.at("photos.family.org", "/api/server/ping")).status).toBe(404);
    w.prove("photos.family.org");
    expect((await w.platform<Wire>(OWNER, `/${s.id}/custom-hostname`)).body.data.state).toBe("active");
    expect(await (await w.at("photos.family.org", "/api/server/ping")).json()).toEqual({ res: "pong" });
    expect(await (await w.at("photos.family.org", "/.well-known/immich")).json()).toEqual({ api: { endpoint: "/api" } });
    expect((await w.at("photos.family.org", "/api/users/me")).status).toBe(401);
    expect((await w.at("photos.family.org", "/api/users/me", { authorization: `Bearer ${token}` })).status).toBe(200);
    expect((await w.platform<{ url: string }>(OWNER, `/${s.id}`)).body.data.url).toBe("https://photos.family.org");
    // The platform's own routes are not there, whatever is sent.
    expect((await w.at("photos.family.org", `/v1/organizations/x/immich-servers`, { "x-actor-subject-id": OWNER, host: "immich-gateway.internal", "x-forwarded-host": "immich-gateway.internal" })).status).toBe(404);
    await w.platform(OWNER, `/${s.id}:pause`, "POST");
    expect((await w.at("photos.family.org", "/api/server/ping")).status).toBe(503);
  });

  it("also at <slug>.<domain>, where servers have a domain", async () => {
    const w = await saas();
    await w.createServer("home");
    expect((await w.at("home.pixelroll.app", "/api/server/ping")).status).toBe(200);
    expect((await w.at("nobody.pixelroll.app", "/api/server/ping")).status).toBe(404);
    expect((await w.at("a.home.pixelroll.app", "/api/server/ping")).status).toBe(404);
  });

  it("belong to one server; giving one back, or deleting the server, frees it", async () => {
    const w = await saas();
    const [a, b] = [await w.createServer("first"), await w.createServer("second")];
    await w.put(a.id, "photos.family.org");
    const taken = await w.put(b.id, "photos.family.org");
    expect([taken.status, taken.body.error?.code]).toEqual([409, "hostname_taken"]);
    expect((await w.put(a.id, "other.family.org")).status).toBe(409);
    expect((await w.platform(OWNER, `/${a.id}/custom-hostname`, "DELETE")).status).toBe(200);
    expect(w.names.size).toBe(0);
    expect((await w.put(b.id, "photos.family.org")).status).toBe(201);
    w.prove("photos.family.org");
    await w.platform(OWNER, `/${b.id}/custom-hostname`);
    await w.platform(OWNER, `/${b.id}`, "DELETE");
    expect(w.names.size).toBe(0);
    expect((await w.at("photos.family.org", "/api/server/ping")).status).toBe(404);
    expect((await w.put(a.id, "photos.family.org")).status).toBe(201);
  });

  it("someone who never proves a name does not keep its owner from it; one who has, does", async () => {
    const w = await saas();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const squat = (await w.platform<{ id: string }>("usr_owner", "", "POST", { name: "Squat" }, OTHER_ORG)).body.data;
    await w.platform("usr_owner", `/${squat.id}/custom-hostname`, "PUT", { hostname: "photos.family.org" }, OTHER_ORG);
    const s = await w.createServer("home");
    expect((await w.put(s.id, "photos.family.org")).status).toBe(409);
    pass(8 * DAY);
    expect((await w.put(s.id, "photos.family.org")).status).toBe(201);
    w.prove("photos.family.org");
    await w.platform(OWNER, `/${s.id}/custom-hostname`);
    pass(8 * DAY);
    expect((await w.platform("usr_owner", `/${squat.id}/custom-hostname`, "PUT", { hostname: "photos.family.org" }, OTHER_ORG)).status).toBe(409);
  });

  it("when Cloudflare is down, nothing is half done", async () => {
    const w = await saas();
    const s = await w.createServer("home");
    w.cf.down = true;
    expect((await w.put(s.id, "photos.family.org")).status).toBe(502);
    expect((await w.platform(OWNER, `/${s.id}/custom-hostname`)).body.data).toBeNull();
    w.cf.down = false;
    await w.put(s.id, "photos.family.org");
    w.prove("photos.family.org");
    await w.platform(OWNER, `/${s.id}/custom-hostname`);
    w.cf.down = true;
    expect((await w.platform(OWNER, `/${s.id}/custom-hostname`, "DELETE")).status).toBe(502);
    expect((await w.at("photos.family.org", "/api/server/ping")).status).toBe(200);
    // Deleting the server does not wait for Cloudflare; the name is freed when it is next wanted.
    expect((await w.platform(OWNER, `/${s.id}`, "DELETE")).status).toBe(200);
    expect((await w.at("photos.family.org", "/api/server/ping")).status).toBe(404);
    w.cf.down = false;
    const next = await w.createServer("next");
    expect((await w.put(next.id, "photos.family.org")).status).toBe(201);
  });

  it("only a manager changes them", async () => {
    const w = await saas();
    const s = await w.createServer("home");
    for (const method of ["GET", "PUT", "DELETE"]) expect((await w.platform(ANN, `/${s.id}/custom-hostname`, method, method === "GET" ? undefined : { hostname: "x.family.org" })).status).toBe(403);
    expect(w.calls).toEqual([]);
  });

  it("are names someone can have, never ones that mean something here", () => {
    const env = { IMMICH_HOSTNAMES_TARGET: "servers.pixelroll.app", SERVERS_DOMAIN: "photos.pixelroll.app" } as never;
    expect(hostnameOf(env, " Photos.Example.org ")).toBe("photos.example.org");
    for (const bad of ["immich-gateway.internal", "x.internal", "localhost", "pixelroll.app", "a.pixelroll.app", "servers.pixelroll.app", "x.workers.dev", "1.2.3.4", "photos", "*.family.org", "a_b.family.org", "family.org/x", "family.org:443", "-a.family.org", "[::1]", "", null, 5]) {
      expect({ bad, is: hostnameOf(env, bad) }).toEqual({ bad, is: null });
    }
  });
});

describe("a workspace that ends with a deleted account (PXN-2)", () => {
  it("gives its hostnames back before anything forgets them, and only when the record says that it ends", async () => {
    const w = await saas();
    const s = await w.createServer("home");
    await w.put(s.id, "photos.family.org");
    const db = w.env.PLATFORM_DB as D1Database;
    const org = orgUuid(ORG);
    await db.prepare("INSERT INTO identity_users (id, email, email_lower, created_at, updated_at) VALUES ('owner', 'a@example.com', 'a@example.com', 'x', 'x')").run();
    await db.prepare("INSERT INTO membership_organizations (id, name, slug, slug_lower, created_at, updated_at) VALUES (?, 'W', 'w', 'w', 'x', 'x')").bind(org).run();
    await db.prepare("INSERT INTO membership_organization_members (id, org_id, subject_id, created_at, updated_at) VALUES ('m', ?, 'usr_owner', 'x', 'x')").bind(org).run();
    const { route: photos } = await import("@photos-worker/router");
    const { route: gateway } = await import("@immich-gateway-worker/router");
    const ask = async (to: typeof gateway, host: string, caller = "identity-worker") => {
      const r = await to(new Request(`https://${host}/v1/internal/organizations/${ORG}:ended`, { method: "POST", headers: { "x-internal-actor": caller } }), w.env as never);
      return [r.status, ((await r.json()) as { data?: { done: boolean } }).data?.done];
    };
    expect(await ask(gateway, "immich-gateway.internal")).toEqual([409, undefined]);
    await closeAccount(createSqlExecutor(db as never), { id: "d", userId: "owner", files: "keep", now: new Date(Date.now()), undoDays: 0 });
    expect(await ask(gateway, "immich-gateway.internal", "membership-worker")).toEqual([404, undefined]);
    // Its public address answers this to nobody.
    expect((await ask(gateway, "gw.test"))[0]).toBe(404);
    w.cf.down = true;
    expect([await ask(gateway, "immich-gateway.internal"), await ask(photos, "photos.internal")]).toEqual([[502, undefined], [200, false]]);
    expect((await w.control.prepare("SELECT count(*) AS n FROM immich_hostname").first<{ n: number }>())!.n).toBe(1);
    w.cf.down = false;
    expect(await ask(gateway, "immich-gateway.internal")).toEqual([200, true]);
    expect(w.names.size).toBe(0);
    await ask(photos, "photos.internal");
    expect((await w.control.prepare("SELECT count(*) AS n FROM immich_server").first<{ n: number }>())!.n).toBe(0);
  });
});

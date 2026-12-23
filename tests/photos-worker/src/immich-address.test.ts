import { route as gateway } from "@immich-gateway-worker/router";
import { emailOf, immichWorld, OWNER } from "./immich-world";

// The app from the address a person types, building every other address as the
// app's own code does (v4.0.1, mobile/lib): resolveEndpoint in
// services/api.service.dart, buildSharedLinkUrl in utils/url_helper.dart, the
// cookies of ios/Runner/Core/NetworkApiImpl.swift, and the home screen widgets
// of ios/WidgetExtension/ImmichAPI.swift. Nothing here adds what it does not.

async function typed(slug: string, address: string) {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer(slug);
  const get = (url: string, init: RequestInit = {}) => gateway(new Request(url, init), w.env as never);

  let endpoint = address.replace(/\/+$/, "");
  const found = await get(`${endpoint}/.well-known/immich`);
  if (found.status === 200) {
    const said = String(((await found.json()) as { api: { endpoint: string } }).api.endpoint);
    endpoint = (said.startsWith("/") ? endpoint + said : said).replace(/\/+$/, "");
  }
  /** What it calls carries its cookie, for the whole host, and no header that says who it is. */
  let cookie = "";
  const app = async <T>(path: string, method = "GET", body?: unknown) => {
    const res = await get(`${endpoint}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), "user-agent": "immich-ios/4.0.0", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as T };
  };
  const login = await app<{ accessToken: string; userEmail: string }>("/auth/login", "POST", { email: emailOf(OWNER), password: await w.passwordFor(OWNER, server.id) });
  expect(login.status).toBe(201);
  cookie = `immich_access_token=${login.body.accessToken}; immich_is_authenticated=true; immich_auth_type=password`;
  return { w, server, get, app, endpoint, login, token: login.body.accessToken };
}

describe("the Immich app, from the address a person types", () => {
  it.each(["https://gw.test/s/home", "https://gw.test/s/home/", "https://gw.test/s/home/api", "http://gw.test/s/home"])("%s: signs in, and is known by its cookie", async (address) => {
    const { app, endpoint } = await typed("home", address);
    expect(endpoint).toBe("https://gw.test/s/home/api");
    expect((await app("/users/me")).status).toBe(200);
    expect((await app("/search/metadata", "POST", {})).status).toBe(200);
  });

  it("a link made in the app opens at the address the app gives for it", async () => {
    const { w, app, get, login, token } = await typed("home", "https://gw.test/s/home");
    expect(login.headers.get("set-cookie")).toContain("Path=/s/home;");
    const id = await w.backUp("home", token);
    const { externalDomain } = (await app<{ externalDomain: string }>("/server/config")).body;
    const base = externalDomain || "https://gw.test"; // getServerUrl(): the host alone
    const made = await app<{ key: string; slug: string }>("/shared-links", "POST", { type: "INDIVIDUAL", assetIds: [id], slug: "trek" });
    expect(made.status).toBe(201);
    for (const path of [`share/${made.body.key}`, `s/${made.body.slug}`]) {
      const page = await get(`${base.endsWith("/") ? base : `${base}/`}${path}`);
      expect([path, page.status, page.headers.get("content-type")]).toEqual([path, 200, "text/html; charset=utf-8"]);
      expect(await page.text()).toContain("<img");
    }
  });

  it("the home screen widgets, which put the session in the address", async () => {
    const { w, get, endpoint, token } = await typed("home", "https://gw.test/s/home");
    const id = await w.backUp("home", token);
    await w.run();
    const ask = (path: string, more = "", init: RequestInit = {}) => get(`${endpoint}${path}?sessionKey=${token}${more}`, init);
    const random = await ask("/search/random", "", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ size: 1, type: "IMAGE", albumIds: [] }) });
    expect([random.status, ((await random.json()) as { id: string }[]).map((a) => a.id)]).toEqual([200, [id]]);
    for (const [path, more] of [["/albums", ""], ["/memories", "&for=2026-05-01"], [`/assets/${id}/thumbnail`, "&size=preview&edited=true"]] as const) expect([path, (await ask(path, more)).status]).toEqual([path, 200]);
  });
});

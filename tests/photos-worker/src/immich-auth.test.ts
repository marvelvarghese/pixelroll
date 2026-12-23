import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { controlScope, createTenant, newId } from "@saas/photos-db";
import { route } from "@immich-gateway-worker/router";
import { hashPassword, verifyPassword } from "@immich-gateway-worker/immich/auth";
import { d1 } from "./d1-sqlite";
import required from "../../../packages/contracts/immich/required-fields.json";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const USER = "usr_b955a0c7cd3c4539b6b80766c54d179f";
const membership = {
  fetch: async (_u: string, init?: RequestInit) => {
    const { orgId } = JSON.parse(String(init?.body)) as { orgId: string };
    return Response.json({ data: { memberships: [{ kind: "role_assignment", role: "owner", scope: { kind: "organization", orgId } }] } });
  },
} as unknown as Fetcher;

/** Fails with the missing keys, so a shape drift names itself. */
function expectShape(dto: keyof typeof required, body: Record<string, unknown>) {
  const missing = (required[dto] as string[]).filter((k) => !(k in body));
  expect({ dto, missing }).toEqual({ dto, missing: [] });
}

async function world() {
  const env = {
    ENVIRONMENT: "t",
    PUBLIC_GATEWAY_URL: "https://gw.test",
    CONSOLE_URL: "https://console.test",
    DB_CONTROL: d1(photosControlManifest),
    DB_IDX_00: d1(photosIndexManifest),
    DB_IDX_01: d1(photosIndexManifest),
    DB_IDX_02: d1(photosIndexManifest),
    DB_IDX_03: d1(photosIndexManifest),
    MEMBERSHIP_WORKER: membership,
  };
  const ctx = await createTenant(env, { id: newId("ten"), orgId: ORG, projectId: "default", actorId: USER, now: 1 });
  const library = newId("lib");
  await controlScope(env, ctx).insert("photos_library", { id: library, name: "Photos", created_at: 1 });
  await controlScope(env, ctx).insert("photos_library_member", { library_id: library, user_id: USER, role: "owner" });
  const platform = (path: string, init: RequestInit = {}) =>
    route(
      new Request(`https://immich-gateway.internal/v1/organizations/${ORG}${path}`, { ...init, headers: { "x-actor-subject-id": USER, "x-actor-email": "Me@Example.com", "content-type": "application/json" } }),
      env as never,
    );
  const app = (path: string, init: RequestInit = {}) => route(new Request(`https://gw.test/s/home/api${path}`, init), env as never);
  const server = await (await platform("/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home", slug: "home" }) })).json() as { data: { id: string } };
  return { platform, app, env, serverId: server.data.id };
}

const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });

describe("app passwords", () => {
  it("hash with PBKDF2 and verify only the right password", async () => {
    const h = await hashPassword("abcde-fghij");
    expect(h).toMatch(/^pbkdf2\$100000\$/);
    expect(await verifyPassword("abcde-fghij", h)).toBe(true);
    expect(await verifyPassword("abcde-fghik", h)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
});

describe("signing the Immich app in", () => {
  it("logs in with an app password, answers the signed-in endpoints, and logs out", async () => {
    const { platform, app, serverId } = await world();
    const created = (await json(await platform(`/immich-servers/${serverId}/app-passwords`, { method: "POST", body: JSON.stringify({ label: "Pixel 9" }) }))).data as { password: string; email: string };
    expect(created.password).toMatch(/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/);
    expect(created.email).toBe("me@example.com");
    const listed = (await json(await platform(`/immich-servers/${serverId}/app-passwords`))).data as Record<string, unknown>[];
    expect(JSON.stringify(listed)).not.toContain(created.password);

    expect((await app("/auth/login", post({ email: "me@example.com", password: "wrong-wrong-wrong-wrong" }))).status).toBe(401);
    const login = await app("/auth/login", post({ email: "ME@example.com", password: created.password }));
    expect(login.status).toBe(201);
    const l = await json(login);
    expectShape("LoginResponseDto", l);
    expect(l.userId).toBe("b955a0c7-cd3c-4539-b6b8-0766c54d179f");
    const token = String(l.accessToken);

    // The app may send the token three ways.
    for (const headers of [{ authorization: `Bearer ${token}` }, { "x-immich-user-token": token }, { cookie: `a=b; immich_access_token=${token}` }]) {
      expect((await app("/auth/validateToken", { method: "POST", headers })).status).toBe(200);
    }
    const auth = { authorization: `Bearer ${token}` };
    expectShape("UserAdminResponseDto", await json(await app("/users/me", { headers: auth })));
    expectShape("UserPreferencesResponseDto", await json(await app("/users/me/preferences", { headers: auth })));
    expectShape("AuthStatusResponseDto", await json(await app("/auth/status", { headers: auth })));
    expectShape("ServerStorageResponseDto", await json(await app("/server/storage", { headers: auth })));
    expect((await app("/users/me")).status).toBe(401);

    const sessions = (await json(await platform(`/immich-servers/${serverId}/sessions`))).data as unknown[];
    expect(sessions).toHaveLength(1);
    expectShape("LogoutResponseDto", await json(await app("/auth/logout", { method: "POST", headers: auth })));
    expect((await app("/auth/validateToken", { method: "POST", headers: auth })).status).toBe(401);
  });

  it("serves the unauthenticated server group in Immich v4.0.1's shapes", async () => {
    const { app, env } = await world();
    const v = await json(await app("/server/version"));
    expectShape("ServerVersionResponseDto", v);
    expect(v).toMatchObject({ major: 4, minor: 0, patch: 1, featureLevel: 5 });
    expectShape("ServerFeaturesDto", await json(await app("/server/features")));
    // A map only with a style of our own: the app would otherwise ask a tile service that is not ours to use.
    const map = async () => [((await json(await app("/server/features"))) as { map: boolean }).map, ((await json(await app("/server/config"))) as { mapDarkStyleUrl: string }).mapDarkStyleUrl];
    expect(await map()).toEqual([false, ""]);
    Object.assign(env, { MAP_LIGHT_STYLE_URL: "http://tiles.test/a.json" });
    expect(await map()).toEqual([false, ""]);
    Object.assign(env, { MAP_LIGHT_STYLE_URL: "https://tiles.test/a.json" });
    expect(await map()).toEqual([true, "https://tiles.test/a.json"]);
    expectShape("ServerConfigDto", await json(await app("/server/config")));
    expectShape("ServerMediaTypesResponseDto", await json(await app("/server/media-types")));
    expectShape("PublicConfigDto", await json(await app("/public/config")));
    expectShape("ServerPingResponse", await json(await app("/server/ping")));
  });

  it("names the source in /server/about (AGPL-3.0, PXO-1)", async () => {
    const { app } = await world();
    const about = await json(await app("/server/about"));
    expectShape("ServerAboutResponseDto", about);
    expect(about).toMatchObject({ version: "v4.0.1", licensed: false, sourceUrl: "https://github.com/marvelvarghese/pixelroll", repository: "marvelvarghese/pixelroll" });
  });

  it("signs in through OAuth: authorize URL, console approval, single-use PKCE code", async () => {
    const { platform, app, serverId } = await world();
    const verifier = "v".repeat(50);
    const challenge = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect((await app("/oauth/authorize", post({ redirectUri: "https://evil.test/cb" }))).status).toBe(400);
    const auth = await json(await app("/oauth/authorize", post({ redirectUri: "app.immich:///oauth-callback", state: "s1", codeChallenge: challenge })));
    expectShape("OAuthAuthorizeResponseDto", auth);
    const u = new URL(String(auth.url));
    expect(u.origin + u.pathname).toBe("https://console.test/immich/authorize");
    expect(u.searchParams.get("server")).toBe("home");

    // The console, with the user signed in, approves and gets the app's redirect.
    const approved = (await json(await platform(`/immich-servers/${serverId}/oauth-codes`, {
      method: "POST", body: JSON.stringify({ redirectUri: "app.immich:///oauth-callback", state: "s1", codeChallenge: challenge }),
    }))).data as { redirect: string };
    expect(approved.redirect).toMatch(/^app\.immich:\/\/\/oauth-callback\?code=[\w-]+&state=s1$/);

    expect((await app("/oauth/callback", post({ url: approved.redirect, codeVerifier: "wrong".repeat(10) }))).status).toBe(401);
    // A failed attempt burns the code too: single use.
    expect((await app("/oauth/callback", post({ url: approved.redirect, codeVerifier: verifier }))).status).toBe(401);

    const again = (await json(await platform(`/immich-servers/${serverId}/oauth-codes`, { method: "POST", body: JSON.stringify({ redirectUri: "app.immich:///oauth-callback", codeChallenge: challenge }) }))).data as { redirect: string };
    const ok = await app("/oauth/callback", post({ url: again.redirect, codeVerifier: verifier }));
    expect(ok.status).toBe(201);
    expectShape("LoginResponseDto", await json(ok));
  });

  it("refuses an OAuth approval with a foreign redirect", async () => {
    const { platform, serverId } = await world();
    expect((await platform(`/immich-servers/${serverId}/oauth-codes`, { method: "POST", body: JSON.stringify({ redirectUri: "https://evil.test/" }) })).status).toBe(400);
  });
});

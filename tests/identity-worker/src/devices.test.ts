/// <reference types="@cloudflare/workers-types" />
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { manifest } from "@saas/db/manifest";
import type { Env } from "../../../apps/identity-worker/src/env";
import { handleOAuthCallback } from "../../../apps/identity-worker/src/handlers/oauth-callback";
import type { OAuthProvider } from "../../../apps/identity-worker/src/oauth/providers";
import { route } from "../../../apps/identity-worker/src/router";
import { s256 } from "../../../apps/identity-worker/src/services/devices";

// Phones that stay signed in (PXN-3), through the worker's own router, on the
// real schema in SQLite, which is what D1 is.

const db = new DatabaseSync(":memory:");
for (const m of manifest.migrations.filter((x) => x.context === "control" || x.context === "identity")) {
  db.exec(readFileSync(new URL(`../../../packages/db/src/migrations/${m.path}`, import.meta.url), "utf8"));
}
const PLATFORM_DB = {
  prepare(sql: string) {
    let bound: unknown[] = [];
    const s = { bind: (...v: unknown[]) => ((bound = v), s), all: async () => ({ results: db.prepare(sql).all(...(bound as never[])), success: true }) };
    return s;
  },
};
const env = {
  ENVIRONMENT: "local", DEBUG_DELIVERY: "true", PLATFORM_DB,
  GITHUB_OAUTH_CLIENT_ID: "client", GITHUB_OAUTH_CLIENT_SECRET: "client-secret", OAUTH_STATE_SECRET: "state-secret-0123456789abcdef",
  OAUTH_REDIRECT_BASE_URL: "http://localhost:8787", OAUTH_ALLOWED_CONSOLE_ORIGINS: "https://console.example",
  OAUTH_APP_CLIENTS: "android=app.example.debug:/signin, bad=javascript:/x, plain=http://a.example/x",
} as unknown as Env;

interface Tokens { token: string; renewalToken: string; deviceId: string; expiresAt: string; user: { id: string; email: string } }
const ask = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await route(new Request(`https://identity.internal${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
  return { status: res.status, headers: res.headers, json: (await res.json()) as { data: never; error?: { code: string; details: { fields?: Record<string, unknown> } } } };
};
const PHONE = { name: "Asha's phone", kind: "android" };
const signIn = async (email: string, device: unknown = PHONE) => {
  const { challengeId, delivery } = (await ask("POST", "/v1/auth/login/start", { email })).json.data as { challengeId: string; delivery: { code: string } };
  return ask("POST", "/v1/auth/login/complete", { challengeId, code: delivery.code, ...(device ? { device } : {}) });
};
const phone = async (email: string) => (await signIn(email)).json.data as unknown as Tokens;
const renew = async (renewalToken: string) => {
  const r = await ask("POST", "/v1/auth/devices:renew", { renewalToken });
  return { status: r.status, ...(r.json.data as unknown as Tokens) };
};
const open = async (token: string) => (await ask("GET", "/v1/auth/session", undefined, token)).status;
const list = async (token: string) => (await ask("GET", "/v1/auth/devices", undefined, token)).json.data as unknown as { id: string; name: string; current: boolean }[];
const past = (ms: number) => new Date(Date.now() - ms).toISOString();
const DAY = 86_400_000;
const events = () => (db.prepare("SELECT event_type || ' ' || metadata AS e FROM identity_security_events ORDER BY created_at, rowid").all() as { e: string }[]).map((r) => r.e);

describe("a phone", () => {
  it("gets an hour and a renewal token; a browser's session is as it was", async () => {
    const r = await signIn("one@example.com");
    const t = r.json.data as unknown as Tokens;
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(new Date(t.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(3_600_000);
    expect(await open(t.token)).toBe(200);
    const b = (await signIn("one@example.com", null)).json.data as unknown as Tokens;
    expect(b.renewalToken).toBeUndefined();
    expect(new Date(b.expiresAt).getTime() - Date.now()).toBeGreaterThan(29 * DAY);
    // A session from before the migration has no device.
    expect(await list(b.token)).toMatchObject([{ id: t.deviceId, name: "Asha's phone", current: false }]);
    expect(await list(t.token)).toMatchObject([{ current: true }]);
    expect((await signIn("one@example.com", { name: "", kind: "android" })).status).toBe(422);
    expect((await signIn("one@example.com", { name: "x", kind: "toaster" })).status).toBe(422);
  });

  it("renews for as long as it is used", async () => {
    let t = await phone("long@example.com");
    for (let i = 0; i < 5; i++) {
      db.prepare("UPDATE identity_devices SET last_used_at = ? WHERE id = (SELECT device_id FROM identity_sessions ORDER BY rowid DESC LIMIT 1)").run(past(59 * DAY));
      const n = await renew(t.renewalToken);
      expect(n.status).toBe(200);
      expect(n.renewalToken).not.toBe(t.renewalToken);
      t = n;
    }
    db.prepare("UPDATE identity_devices SET last_used_at = ?").run(past(61 * DAY));
    const before = events().length;
    expect((await renew(t.renewalToken)).status).toBe(401);
    // Too late is not copied: nobody is warned.
    expect(events().length).toBe(before);
  });

  it("is not locked out when an answer is lost, however often", async () => {
    const t = await phone("lost@example.com");
    await renew(t.renewalToken);
    await renew(t.renewalToken);
    const n = await renew(t.renewalToken);
    expect(n.status).toBe(200);
    expect((await renew(n.renewalToken)).status).toBe(200);
  });

  it("is ended when a token comes back after its successor was used", async () => {
    const a = await phone("copied@example.com");
    const b = await renew(a.renewalToken);
    const c = await renew(b.renewalToken);
    expect(c.status).toBe(200);
    expect((await renew(a.renewalToken)).status).toBe(401);
    // The phone's own is over too: nobody can say which of the two it is.
    expect((await renew(c.renewalToken)).status).toBe(401);
    expect(await open(c.token)).toBe(401);
    expect(events().at(-1)).toContain('device.ended {"why":"copied"');
    // And the person finds it in Security activity.
    const seen = (await ask("GET", "/v1/auth/security-events", undefined, (await phone("copied@example.com")).token)).json.data as unknown as { securityEvents: { eventType: string; metadata: unknown }[] };
    expect(seen.securityEvents.find((x) => x.eventType === "device.ended")?.metadata).toMatchObject({ why: "copied" });
  });

  it("two renewals at once leave one line", async () => {
    const t = await phone("twice@example.com");
    const [a, b] = await Promise.all([renew(t.renewalToken), renew(t.renewalToken)]);
    const after = [(await renew(a.renewalToken)).status, (await renew(b.renewalToken)).status];
    expect(after.filter((s) => s === 200).length).toBeLessThanOrEqual(1);
  });

  it("a made-up token ends nobody's phone", async () => {
    const t = await phone("made@example.com");
    const [id] = t.renewalToken.split(".");
    expect((await renew(`${id}.${"0".repeat(32)}.${"0".repeat(64)}`)).status).toBe(401);
    expect((await renew("nonsense")).status).toBe(401);
    expect((await renew(t.renewalToken)).status).toBe(200);
  });

  it("its earlier sessions end soon after a renewal", async () => {
    const t = await phone("soon@example.com");
    await renew(t.renewalToken);
    const left = db.prepare("SELECT expires_at AS e FROM identity_sessions WHERE device_id = (SELECT device_id FROM identity_sessions ORDER BY rowid DESC LIMIT 1) ORDER BY rowid LIMIT 1").get() as { e: string };
    expect(new Date(left.e).getTime() - Date.now()).toBeLessThanOrEqual(60_000);
  });

  it("signing out ends all of it", async () => {
    const t = await phone("out@example.com");
    expect((await ask("POST", "/v1/auth/logout", undefined, t.token)).status).toBe(200);
    expect(await open(t.token)).toBe(401);
    expect((await renew(t.renewalToken)).status).toBe(401);
  });

  it("is ended from elsewhere, but not by somebody else", async () => {
    const [t, other] = [await phone("mine@example.com"), await phone("other@example.com")];
    const second = await phone("mine@example.com");
    expect((await ask("DELETE", `/v1/auth/devices/${t.deviceId}`, undefined, other.token)).status).toBe(404);
    expect(await open(t.token)).toBe(200);
    expect((await ask("DELETE", `/v1/auth/devices/${t.deviceId}`, undefined, second.token)).status).toBe(200);
    expect(await open(t.token)).toBe(401);
    expect((await renew(t.renewalToken)).status).toBe(401);
    expect((await list(second.token)).length).toBe(1);
    expect((await ask("GET", "/v1/auth/devices")).status).toBe(401);
  });

  it("a closed account ends sessions, renewals and signing in", async () => {
    const t = await phone("closed@example.com");
    db.prepare("UPDATE identity_users SET status = 'suspended' WHERE email = 'closed@example.com'").run();
    expect(await open(t.token)).toBe(401);
    expect((await renew(t.renewalToken)).status).toBe(401);
    expect((await signIn("closed@example.com")).status).toBe(422);
  });
});

describe("Google and GitHub, back into the app", () => {
  const VERIFIER = "v".repeat(43);
  const STATE = "app-state-0123456789";
  const provider = (subject: string): OAuthProvider => ({ id: "github", displayName: "GitHub", buildAuthorizeUrl: () => "", exchangeCode: async () => "access", fetchIdentity: async () => ({ subject, email: `${subject}@example.com`, emailVerified: true, displayName: "Sam" }) });
  const start = async (q: Record<string, string>) => route(new Request(`https://identity.internal/v1/auth/oauth/github/start?${new URLSearchParams(q)}`), env);
  const good = async () => ({ client: "android", code_challenge: await s256(VERIFIER), code_challenge_method: "S256", app_state: STATE });
  const back = async (subject: string, e: Env = env, query = "code=x") => {
    const res = await start(await good());
    const state = new URL(res.headers.get("location")!).searchParams.get("state")!;
    return handleOAuthCallback(new Request(`https://identity.internal/v1/auth/oauth/github/callback?${query}&state=${encodeURIComponent(state)}`, { headers: { cookie: res.headers.get("set-cookie")!.split(";")[0]! } }), e, "req", { provider: provider(subject) });
  };
  const exchange = (code: string, more: Record<string, unknown> = {}) => ask("POST", "/v1/auth/app:exchange", { client: "android", code, verifier: VERIFIER, device: PHONE, ...more });

  it("refuses a start without S256, with an address, or for an app that is not set", async () => {
    const q = await good();
    expect((await start(q)).status).toBe(302);
    const none = { client: q.client, code_challenge: q.code_challenge, app_state: q.app_state };
    for (const bad of [none, { ...q, code_challenge_method: "plain" }, { ...q, code_challenge: "" }, { ...q, app_state: "short" }, { ...q, client: "ios" }, { ...q, client: "bad" }, { ...q, client: "plain" }, { ...q, return_to: "https://console.example/x" }]) {
      expect((await start(bad as Record<string, string>)).status).toBe(422);
    }
    expect((await route(new Request(`https://identity.internal/v1/auth/oauth/github/start?${new URLSearchParams(q)}`), { ...env, OAUTH_APP_CLIENTS: undefined } as unknown as Env)).status).toBe(422);
  });

  it("returns a code and never a session, and the code opens a phone's session once", async () => {
    const res = await back("sam");
    const to = res.headers.get("location")!;
    expect(to).toMatch(/^app\.example\.debug:\/signin\?code=[0-9a-f]{64}&state=app-state-0123456789$/);
    expect(to).not.toMatch(/token|sps_|#/);
    const code = /code=([0-9a-f]+)/.exec(to)![1]!;

    expect((await exchange(code, { verifier: "w".repeat(43) })).status).toBe(401);
    expect((await exchange(code, { client: "ios" })).status).toBe(422);
    const r = await exchange(code);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const t = r.json.data as unknown as Tokens;
    expect(t.user.email).toBe("sam@example.com");
    expect(await open(t.token)).toBe(200);
    // Without the secret a used code tells nothing and ends nothing.
    expect((await exchange(code, { verifier: "w".repeat(43) })).status).toBe(401);
    expect(await open(t.token)).toBe(200);
    // With it, the first use is in doubt.
    expect((await exchange(code)).status).toBe(401);
    expect(await open(t.token)).toBe(401);
  });

  it("two exchanges at once give one", async () => {
    const code = /code=([0-9a-f]+)/.exec((await back("race")).headers.get("location")!)![1]!;
    expect((await Promise.all([exchange(code), exchange(code)])).map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it("a code is over after a minute", async () => {
    const code = /code=([0-9a-f]+)/.exec((await back("slow")).headers.get("location")!)![1]!;
    db.prepare("UPDATE identity_app_codes SET expires_at = ? WHERE consumed_at IS NULL").run(past(1));
    expect((await exchange(code)).status).toBe(401);
  });

  it("a renewal stops once what it signed in with is taken away", async () => {
    const code = /code=([0-9a-f]+)/.exec((await back("unlinked")).headers.get("location")!)![1]!;
    const t = (await exchange(code)).json.data as unknown as Tokens;
    db.prepare("DELETE FROM identity_auth_identities WHERE subject = 'unlinked'").run();
    expect((await renew(t.renewalToken)).status).toBe(401);
    expect(events().at(-1)).not.toContain("copied");
  });

  it("a refusal goes back to the app too, and an address that was changed meanwhile does not", async () => {
    expect((await back("no", env, "error=access_denied")).headers.get("location")).toBe(`app.example.debug:/signin?error=access_denied&state=${STATE}`);
    expect((await back("no", { ...env, OAUTH_APP_CLIENTS: "android=app.other:/signin" } as unknown as Env)).status).toBe(400);
  });
});

it("no token, code or verifier is in the database's words or in an event", async () => {
  const said: string[] = [];
  /* eslint-disable no-console -- listens to what is logged */
  const words = ["log", "warn", "error", "info"] as const;
  const real = words.map((m) => console[m]);
  for (const m of words) console[m] = (...a: unknown[]) => void said.push(JSON.stringify(a));
  const t = await phone("quiet@example.com");
  const n = await renew(t.renewalToken);
  words.forEach((m, i) => (console[m] = real[i]!));
  /* eslint-enable no-console */
  const all = said.join() + ["identity_devices", "identity_sessions", "identity_app_codes", "identity_security_events"].map((x) => JSON.stringify(db.prepare(`SELECT * FROM ${x}`).all())).join();
  for (const secret of [t.token, t.renewalToken, n.token, n.renewalToken].flatMap((x) => x.split(".").slice(1))) expect(all).not.toContain(secret);
  expect(all).not.toContain("v".repeat(43));
});

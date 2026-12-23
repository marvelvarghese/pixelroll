import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  handleMintCredential,
  handleOAuthCallback,
  handleOAuthStart,
  handleRevokeCredential,
  handleStoreCredential,
  validateS3,
  validateWebDav,
} from "@integrations-worker/storage-custody";
import { route } from "@integrations-worker/router";
import type { Env } from "@integrations-worker/env";

// The custody migration on real SQLite (node:sqlite), behind a small D1 shim.
type Db = { exec(sql: string): void; prepare(sql: string): { run(...p: unknown[]): { changes: number | bigint }; all(...p: unknown[]): unknown[] } };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (p: string) => Db };
const migration = (id: string) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/src/migrations", id, "up.sql"), "utf8");

function platformDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(migration("200_integrations_storage_credentials"));
  db.exec(migration("210_integrations_storage_grants"));
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    first: async () => (db.prepare(sql).all(...params)[0] ?? null),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
  });
  return { raw: db, d1: { prepare: (sql: string) => stmt(sql) } as unknown as D1Database };
}

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const OTHER = "org_00000000000000000000000000000001";
const KEY = "a".repeat(64);
const S3 = { endpoint: "https://acc.r2.cloudflarestorage.com/", bucket: "my-photos", region: "auto", accessKeyId: "AKIA1234", secretAccessKey: "super-secret-value" };

function env(db: D1Database, extra: { [K in keyof Env]?: Env[K] | undefined } = {}): Env {
  return { ENVIRONMENT: "test", PLATFORM_DB: db, STORAGE_CREDENTIALS_KEY: KEY, ...extra } as Env;
}

const post = (body: unknown) => new Request("https://integrations.internal/x", { method: "POST", body: JSON.stringify(body) });
const data = async (r: Response) => ((await r.json()) as { data: Record<string, unknown> }).data;

describe("S3 credential custody", () => {
  it("stores keys encrypted: nothing secret is readable in the database", async () => {
    const { raw, d1 } = platformDb();
    const res = await handleStoreCredential(post({ orgId: ORG, actorId: "usr_1", provider: "s3-compatible", credentials: S3 }), env(d1), "r");
    expect(res.status).toBe(201);
    const out = await data(res);
    expect(out.ref).toMatch(/^isc_[0-9a-f]{32}$/);
    expect(out.facts).toEqual({ endpoint: "https://acc.r2.cloudflarestorage.com", bucket: "my-photos", region: "auto", accessKeyIdHint: "…1234" });
    const dump = JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_grants").all());
    expect(dump).not.toContain("super-secret-value");
    expect(dump).not.toContain("AKIA1234");
  });

  it("mints the keys back for the same org only", async () => {
    const { d1 } = platformDb();
    const { ref } = await data(await handleStoreCredential(post({ orgId: ORG, actorId: "u", provider: "s3-compatible", credentials: S3 }), env(d1), "r"));
    const minted = await data(await handleMintCredential(String(ref), post({ orgId: ORG }), env(d1), "r"));
    expect(minted).toMatchObject({ kind: "s3", accessKeyId: "AKIA1234", secretAccessKey: "super-secret-value", bucket: "my-photos" });
    expect((await handleMintCredential(String(ref), post({ orgId: OTHER }), env(d1), "r")).status).toBe(404);
  });

  it("revokes: a revoked credential cannot be minted", async () => {
    const { d1 } = platformDb();
    const { ref } = await data(await handleStoreCredential(post({ orgId: ORG, actorId: "u", provider: "s3-compatible", credentials: S3 }), env(d1), "r"));
    expect((await handleRevokeCredential(String(ref), post({ orgId: OTHER }), env(d1), "r")).status).toBe(404);
    expect((await handleRevokeCredential(String(ref), post({ orgId: ORG }), env(d1), "r")).status).toBe(200);
    expect((await handleMintCredential(String(ref), post({ orgId: ORG }), env(d1), "r")).status).toBe(404);
  });

  it("validates fields and refuses plain http", () => {
    expect(validateS3({ ...S3, endpoint: "http://x" }).endpoint).toBeDefined();
    expect(validateS3({ ...S3, bucket: "A_B" }).bucket).toBeDefined();
    expect(validateS3({ ...S3, secretAccessKey: "x" }).secretAccessKey).toBeDefined();
    expect(validateS3(S3)).toEqual({});
  });

  it("answers 503 without its key, rather than storing anything", async () => {
    const { raw, d1 } = platformDb();
    const res = await handleStoreCredential(post({ orgId: ORG, actorId: "u", provider: "s3-compatible", credentials: S3 }), env(d1, { STORAGE_CREDENTIALS_KEY: undefined }), "r");
    expect(res.status).toBe(503);
    expect(raw.prepare("SELECT count(*) AS n FROM integrations_storage_grants").all()).toEqual([{ n: 0 }]);
  });
});

describe("Google Drive OAuth", () => {
  const google = { GOOGLE_DRIVE_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_DRIVE_CLIENT_SECRET: "csecret", PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test" };

  it("is 409 provider_not_configured until the owner registers a client", async () => {
    const { d1 } = platformDb();
    const res = await handleOAuthStart("google-drive", post({ orgId: ORG, actorId: "u" }), env(d1), "r");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("provider_not_configured");
  });

  async function start(d1: D1Database) {
    const { url } = await data(await handleOAuthStart("google-drive", post({ orgId: ORG, actorId: "usr_1", returnTo: "/storage/connections" }), env(d1, google), "r"));
    return new URL(String(url));
  }

  it("builds a consent URL with the narrow drive.file scope and an offline grant, storing only the state's hash", async () => {
    const { raw, d1 } = platformDb();
    const u = await start(d1);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file openid email");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("redirect_uri")).toBe("https://api.test/ingress/google-drive/callback");
    const state = u.searchParams.get("state")!;
    expect(JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_connects").all())).not.toContain(state);
  });

  it("exchanges the code once, stores the refresh token encrypted, and returns to the console with the ref", async () => {
    const { raw, d1 } = platformDb();
    const state = (await start(d1)).searchParams.get("state")!;
    const idToken = `x.${btoa(JSON.stringify({ email: "me@example.com" }))}.y`;
    const google200 = async () => Response.json({ refresh_token: "1//refresh-secret", id_token: idToken });
    const cb = (s: string) => new Request(`https://api.test/ingress/google-drive/callback?code=abc&state=${s}`);
    const res = await handleOAuthCallback("google-drive", cb(state), env(d1, google), "r", google200);
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://console.test/storage/connections");
    expect(loc.searchParams.get("storageCredential")).toMatch(/^isc_/);
    const dump = JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_grants").all());
    expect(dump).not.toContain("refresh-secret");
    expect(dump).toContain("me@example.com");
    // Single use.
    expect((await handleOAuthCallback("google-drive", cb(state), env(d1, google), "r", google200)).status).toBe(400);
  });

  it("refuses a forged state", async () => {
    const { d1 } = platformDb();
    const res = await handleOAuthCallback("google-drive", new Request(`https://api.test/cb?code=abc&state=${"f".repeat(64)}`), env(d1, google), "r", async () => Response.json({}));
    expect(res.status).toBe(400);
  });

  it("mints a fresh access token from the stored grant", async () => {
    const { d1 } = platformDb();
    const state = (await start(d1)).searchParams.get("state")!;
    const res = await handleOAuthCallback("google-drive", new Request(`https://api.test/cb?code=abc&state=${state}`), env(d1, google), "r", async () => Response.json({ refresh_token: "1//r" }));
    const ref = new URL(res.headers.get("location")!).searchParams.get("storageCredential")!;
    const sent: string[] = [];
    const minted = await data(
      await handleMintCredential(ref, post({ orgId: ORG }), env(d1, google), "r", async (_u, init) => (sent.push(String(init?.body)), Response.json({ access_token: "ya29.fresh", expires_in: 3599 }))),
    );
    expect(minted).toMatchObject({ kind: "oauth", accessToken: "ya29.fresh", expiresIn: 3599 });
    expect(sent[0]).toContain("refresh_token=1%2F%2Fr");
  });

  const cb = (state: string) => new Request(`https://api.test/ingress/google-drive/callback?code=abc&state=${state}`);
  async function connected(d1: D1Database, answer: Record<string, unknown> = { refresh_token: "1//r1" }) {
    const state = (await start(d1)).searchParams.get("state")!;
    const res = await handleOAuthCallback("google-drive", cb(state), env(d1, google), "r", async () => Response.json(answer));
    return new URL(res.headers.get("location")!).searchParams;
  }

  it("binds the code to this browser flow with PKCE", async () => {
    const { d1 } = platformDb();
    const u = await start(d1);
    let sent = new URLSearchParams();
    await handleOAuthCallback("google-drive", cb(u.searchParams.get("state")!), env(d1, google), "r", async (_u, init) => ((sent = new URLSearchParams(String(init?.body))), Response.json({ refresh_token: "r" })));
    const digest = createHash("sha256").update(sent.get("code_verifier")!).digest("base64url");
    expect(u.searchParams.get("code_challenge")).toBe(digest);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("asks for read access to the whole Drive only when that is chosen, and remembers it", async () => {
    const { d1 } = platformDb();
    const r = await handleOAuthStart("google-drive", post({ orgId: ORG, actorId: "u", access: "full" }), env(d1, google), "r");
    const u = new URL(String((await data(r)).url));
    expect(u.searchParams.get("scope")).toContain("auth/drive.readonly");
    const full = "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly openid";
    const res = await handleOAuthCallback("google-drive", cb(u.searchParams.get("state")!), env(d1, google), "r", async () => Response.json({ refresh_token: "r", access_token: "a", scope: full }));
    const ref = new URL(res.headers.get("location")!).searchParams.get("storageCredential")!;
    expect(await data(await handleMintCredential(ref, post({ orgId: ORG }), env(d1, google), "r", async () => Response.json({ access_token: "a" })))).toMatchObject({ facts: { access: "full" } });
    expect((await handleOAuthStart("google-drive", post({ orgId: ORG, actorId: "u", access: "constructor" }), env(d1, google), "r")).status).toBe(400);
    expect((await handleOAuthStart("constructor", post({ orgId: ORG, actorId: "u" }), env(d1, google), "r")).status).toBe(400);
  });

  it("refuses a grant whose access was unticked, storing nothing", async () => {
    const { raw, d1 } = platformDb();
    const q = await connected(d1, { refresh_token: "r", scope: "openid email" });
    expect([q.get("connectError"), q.get("storageCredential")]).toEqual(["scope", null]);
    expect(raw.prepare("SELECT count(*) AS n FROM integrations_storage_grants").all()).toEqual([{ n: 0 }]);
  });

  it("returns only to a path of the console", async () => {
    const { d1 } = platformDb();
    const r = await handleOAuthStart("google-drive", post({ orgId: ORG, actorId: "u", returnTo: "//evil.example/x" }), env(d1, google), "r");
    const state = new URL(String((await data(r)).url)).searchParams.get("state")!;
    const res = await handleOAuthCallback("google-drive", cb(state), env(d1, google), "r", async () => Response.json({ refresh_token: "r" }));
    expect(new URL(res.headers.get("location")!).origin).toBe("https://console.test");
  });

  describe("access tokens", () => {
    const mint = (d1: D1Database, ref: string, f: (body: URLSearchParams) => Response | Promise<Response>) =>
      handleMintCredential(ref, post({ orgId: ORG }), env(d1, google), "r", async (_u, init) => f(new URLSearchParams(String(init?.body))));

    it("are kept, encrypted, and reused until they are about to end", async () => {
      const { raw, d1 } = platformDb();
      const ref = (await connected(d1)).get("storageCredential")!;
      let calls = 0;
      const give = () => (calls++, Response.json({ access_token: `ya29.secret${calls}`, expires_in: 3600 }));
      expect((await data(await mint(d1, ref, give))).accessToken).toBe("ya29.secret1");
      expect((await data(await mint(d1, ref, give))).accessToken).toBe("ya29.secret1");
      expect(calls).toBe(1);
      expect(JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_grants").all())).not.toContain("ya29.secret");
      raw.prepare("UPDATE integrations_storage_grants SET access_expires_at = ?").run(Date.now() + 60_000);
      expect((await data(await mint(d1, ref, give))).accessToken).toBe("ya29.secret2");
    });

    it("last as long as long work asks, within reason", async () => {
      const { raw, d1 } = platformDb();
      const ref = (await connected(d1)).get("storageCredential")!;
      let calls = 0;
      const ask = (minSeconds?: number) => handleMintCredential(ref, post({ orgId: ORG, minSeconds }), env(d1, google), "r", async () => (calls++, Response.json({ access_token: `t${calls}`, expires_in: 3600 })));
      await ask();
      raw.prepare("UPDATE integrations_storage_grants SET access_expires_at = ?").run(Date.now() + 10 * 60_000);
      expect((await data(await ask())).accessToken).toBe("t1");
      expect((await data(await ask(20 * 60))).accessToken).toBe("t2");
      // More than a token can live is not asked for again and again.
      expect((await data(await ask(24 * 3600))).accessToken).toBe("t2");
      expect(calls).toBe(2);
    });

    it("are refreshed once for many callers, and a rotated refresh token is the next one used", async () => {
      const { raw, d1 } = platformDb();
      const ref = (await connected(d1)).get("storageCredential")!;
      const used: string[] = [];
      // As OneDrive and Box do: each refresh token works once.
      const rotate = async (b: URLSearchParams) => {
        const t = b.get("refresh_token")!;
        await new Promise((r) => setTimeout(r, 50));
        if (used.includes(t)) return Response.json({ error: "invalid_grant" }, { status: 400 });
        used.push(t);
        return Response.json({ access_token: `a${used.length}`, refresh_token: `1//r${used.length + 1}`, expires_in: 3600 });
      };
      const out = await Promise.all(Array.from({ length: 8 }, () => mint(d1, ref, rotate).then(data)));
      expect(out.map((o) => o.accessToken)).toEqual(Array(8).fill("a1"));
      raw.prepare("UPDATE integrations_storage_grants SET access_expires_at = 0").run();
      expect((await data(await mint(d1, ref, rotate))).accessToken).toBe("a2");
      expect(used).toEqual(["1//r1", "1//r2"]);
    });

    it("tell a grant that was taken back from a provider that is down", async () => {
      const { d1 } = platformDb();
      const ref = (await connected(d1)).get("storageCredential")!;
      const code = async (r: Response) => [r.status, ((await r.json()) as { error: { code: string } }).error.code];
      expect(await code(await mint(d1, ref, () => new Response("busy", { status: 503 })))).toEqual([503, "provider_unavailable"]);
      expect(await code(await mint(d1, ref, () => Promise.reject(new Error("network"))))).toEqual([503, "provider_unavailable"]);
      expect(await code(await mint(d1, ref, () => Response.json({ error: "invalid_grant" }, { status: 400 })))).toEqual([409, "connection_tripped"]);
      // None of those left it locked.
      expect((await data(await mint(d1, ref, () => Response.json({ access_token: "ok" })))).accessToken).toBe("ok");
    });

    it("go with the credential when it is revoked", async () => {
      const { raw, d1 } = platformDb();
      const ref = (await connected(d1)).get("storageCredential")!;
      await mint(d1, ref, () => Response.json({ access_token: "a" }));
      await handleRevokeCredential(ref, post({ orgId: ORG }), env(d1, google), "r");
      expect(raw.prepare("SELECT access_envelope FROM integrations_storage_grants").all()).toEqual([{ access_envelope: null }]);
    });
  });
});

it("carries credentials stored before migration 210 over", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(migration("200_integrations_storage_credentials"));
  db.prepare("INSERT INTO integrations_storage_credentials (id, org_id, provider, kind, envelope, created_by) VALUES (?, ?, 'google-drive', 'oauth_refresh', '{}', 'u')").run(`isc_${"0".repeat(32)}`, ORG);
  db.exec(migration("210_integrations_storage_grants"));
  db.exec(migration("210_integrations_storage_grants")); // a retried migration changes nothing
  expect(db.prepare("SELECT id, provider, version FROM integrations_storage_grants").all()).toEqual([{ id: `isc_${"0".repeat(32)}`, provider: "google-drive", version: 1 }]);
});

describe("Dropbox OAuth", () => {
  const app = { DROPBOX_CLIENT_ID: "app-id", DROPBOX_CLIENT_SECRET: "app-secret", PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test" };
  const scope = "account_info.read files.metadata.read files.content.read files.content.write";
  const begin = (d1: D1Database, access: string, extra = {}) => handleOAuthStart("dropbox", post({ orgId: ORG, actorId: "u", access }), env(d1, { ...app, ...extra }), "r");

  it("uses the app registered for the access asked for", async () => {
    const { d1 } = platformDb();
    const u = new URL(String((await data(await begin(d1, "app"))).url));
    expect(u.origin + u.pathname).toBe("https://www.dropbox.com/oauth2/authorize");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ client_id: "app-id", token_access_type: "offline", scope, redirect_uri: "https://api.test/ingress/dropbox/callback" });
    expect((await begin(d1, "full")).status).toBe(409);
    const full = await begin(d1, "full", { DROPBOX_FULL_CLIENT_ID: "full-id", DROPBOX_FULL_CLIENT_SECRET: "s" });
    expect(new URL(String((await data(full)).url)).searchParams.get("client_id")).toBe("full-id");
  });

  it("stores the grant with the account's name, and connects even when the name cannot be read", async () => {
    for (const named of [true, false]) {
      const { d1 } = platformDb();
      const state = new URL(String((await data(await begin(d1, "app"))).url)).searchParams.get("state")!;
      const answers = async (u: string, init?: RequestInit) => {
        if (u.endsWith("/oauth2/token")) {
          expect(String(init?.body)).not.toContain("code_verifier");
          return Response.json({ access_token: "sl.a", refresh_token: "r", scope, expires_in: 14400 });
        }
        return named ? Response.json({ email: "me@example.com" }) : new Response("no", { status: 500 });
      };
      const res = await handleOAuthCallback("dropbox", new Request(`https://api.test/x?code=c&state=${state}`), env(d1, app), "r", answers);
      const ref = new URL(res.headers.get("location")!).searchParams.get("storageCredential")!;
      const minted = await data(await handleMintCredential(ref, post({ orgId: ORG }), env(d1, app), "r", async () => Response.json({ access_token: "sl.b" })));
      expect(minted).toMatchObject({ provider: "dropbox", facts: { access: "app", ...(named ? { accountEmail: "me@example.com" } : {}) } });
    }
  });

  it("does not accept a state made for another provider", async () => {
    const { d1 } = platformDb();
    const state = new URL(String((await data(await begin(d1, "app"))).url)).searchParams.get("state")!;
    const res = await handleOAuthCallback("google-drive", new Request(`https://api.test/x?code=c&state=${state}`), env(d1, app), "r", async () => Response.json({}));
    expect(res.status).toBe(400);
  });
});

describe("OneDrive OAuth", () => {
  const app = { ONEDRIVE_CLIENT_ID: "entra-id", ONEDRIVE_CLIENT_SECRET: "s", PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test" };
  const finish = async (d1: D1Database, access: string, scope: string) => {
    const u = new URL(String((await data(await handleOAuthStart("onedrive", post({ orgId: ORG, actorId: "u", access }), env(d1, app), "r"))).url));
    const claims = `x.${btoa(JSON.stringify({ preferred_username: "me@work.example" }))}.y`;
    const res = await handleOAuthCallback("onedrive", new Request(`https://api.test/x?code=c&state=${u.searchParams.get("state")}`), env(d1, app), "r", async () => Response.json({ access_token: "a", refresh_token: "m.r1", id_token: claims, scope }));
    return { asked: u, back: new URL(res.headers.get("location")!).searchParams };
  };

  it("asks for its own folder, and for reading the rest only when that is chosen", async () => {
    const { asked } = await finish(platformDb().d1, "app", "Files.ReadWrite.AppFolder");
    expect(asked.origin + asked.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    expect(asked.searchParams.get("scope")).toBe("offline_access openid email Files.ReadWrite.AppFolder");
    expect((await finish(platformDb().d1, "full", "Files.ReadWrite.AppFolder Files.Read")).asked.searchParams.get("scope")).toMatch(/ Files\.Read$/);
  });

  it("knows a granted scope in either spelling, and notices a missing one", async () => {
    const long = "openid https://graph.microsoft.com/Files.ReadWrite.AppFolder https://graph.microsoft.com/files.read";
    expect((await finish(platformDb().d1, "full", long)).back.get("storageCredential")).toMatch(/^isc_/);
    expect((await finish(platformDb().d1, "full", "openid Files.ReadWrite.AppFolder")).back.get("connectError")).toBe("scope");
  });

  it("keeps the new refresh token Microsoft gives with each use", async () => {
    const { d1 } = platformDb();
    const ref = (await finish(d1, "app", "Files.ReadWrite.AppFolder")).back.get("storageCredential")!;
    const used: (string | null)[] = [];
    const answer = async (_u: string, init?: RequestInit) => (used.push(new URLSearchParams(String(init?.body)).get("refresh_token")), Response.json({ access_token: "a", refresh_token: `m.r${used.length + 1}`, expires_in: 1 }));
    for (let i = 0; i < 3; i++) await handleMintCredential(ref, post({ orgId: ORG }), env(d1, app), "r", answer);
    expect(used).toEqual(["m.r1", "m.r2", "m.r3"]);
  });
});

describe("WebDAV sign-in custody", () => {
  const dav = { url: "https://cloud.example.com/remote.php/dav/files/me/", username: "me", password: "app-pass-1" };

  it("keeps the password encrypted, and mints it for its workspace only", async () => {
    const { raw, d1 } = platformDb();
    const out = await data(await handleStoreCredential(post({ orgId: ORG, actorId: "u", provider: "webdav", credentials: dav }), env(d1), "r"));
    expect(out.facts).toEqual({ url: "https://cloud.example.com/remote.php/dav/files/me", username: "me" });
    expect(JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_grants").all())).not.toContain("app-pass-1");
    expect(await data(await handleMintCredential(String(out.ref), post({ orgId: ORG }), env(d1), "r"))).toMatchObject({ kind: "basic", provider: "webdav", password: "app-pass-1" });
    expect((await handleMintCredential(String(out.ref), post({ orgId: OTHER }), env(d1), "r")).status).toBe(404);
  });

  it("refuses http, a password in the address, and a colon in the name", () => {
    expect(validateWebDav(dav)).toEqual({});
    for (const url of ["http://x/", "https://me:pw@x/", "https://x/?a=1", "nope"]) expect(validateWebDav({ ...dav, url }).url).toBeDefined();
    expect(validateWebDav({ ...dav, username: "a:b" }).username).toBeDefined();
    expect(validateWebDav({ ...dav, password: "" }).password).toBeDefined();
  });

  it("does not take a password for a provider that signs in, or one it does not know", async () => {
    const { d1 } = platformDb();
    for (const provider of ["google-drive", "constructor"]) {
      expect((await handleStoreCredential(post({ orgId: ORG, actorId: "u", provider, credentials: dav }), env(d1), "r")).status).toBe(400);
    }
  });
});

describe("Box OAuth", () => {
  it("asks for no scope, names the account, and keeps each new refresh token", async () => {
    const app = { BOX_CLIENT_ID: "box-id", BOX_CLIENT_SECRET: "s", PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test" };
    const { d1 } = platformDb();
    const asked = new URL(String((await data(await handleOAuthStart("box", post({ orgId: ORG, actorId: "u", access: "app" }), env(d1, app), "r"))).url));
    expect(asked.origin + asked.pathname).toBe("https://account.box.com/api/oauth2/authorize");
    expect([asked.searchParams.has("scope"), asked.searchParams.has("code_challenge"), asked.searchParams.get("redirect_uri")]).toEqual([false, false, "https://api.test/ingress/box/callback"]);
    const res = await handleOAuthCallback("box", new Request(`https://api.test/x?code=c&state=${asked.searchParams.get("state")}`), env(d1, app), "r", async (u) =>
      u.includes("/users/me") ? Response.json({ login: "ana@example.com" }) : Response.json({ access_token: "a", refresh_token: "b.r1", expires_in: 4000, restricted_to: [] }),
    );
    const ref = new URL(res.headers.get("location")!).searchParams.get("storageCredential")!;
    const used: (string | null)[] = [];
    const answer = async (_u: string, init?: RequestInit) => (used.push(new URLSearchParams(String(init?.body)).get("refresh_token")), Response.json({ access_token: "a", refresh_token: `b.r${used.length + 1}`, expires_in: 1 }));
    for (let i = 0; i < 2; i++) expect(await data(await handleMintCredential(ref, post({ orgId: ORG }), env(d1, app), "r", answer))).toMatchObject({ provider: "box", facts: { accountEmail: "ana@example.com", access: "app" } });
    expect(used).toEqual(["b.r1", "b.r2"]);
  });
});

describe("pCloud OAuth", () => {
  const app = { PCLOUD_CLIENT_ID: "pc-id", PCLOUD_CLIENT_SECRET: "pc-secret", PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test" };
  const finish = async (d1: D1Database, back: string, answer: Record<string, unknown> = { result: 0, access_token: "lasting", token_type: "bearer", uid: 1 }) => {
    const asked = new URL(String((await data(await handleOAuthStart("pcloud", post({ orgId: ORG, actorId: "u" }), env(d1, app), "r"))).url));
    const hosts: string[] = [];
    const res = await handleOAuthCallback("pcloud", new Request(`https://api.test/x?code=c&state=${asked.searchParams.get("state")}${back}`), env(d1, app), "r", async (u) => (hosts.push(new URL(u).host), u.endsWith("/userinfo") ? Response.json({ result: 0, email: "ana@example.com" }) : Response.json(answer)));
    return { asked, hosts, back: new URL(res.headers.get("location")!).searchParams };
  };

  it("keeps the token itself, encrypted, and the server that has the account", async () => {
    const { raw, d1 } = platformDb();
    const { asked, hosts, back } = await finish(d1, "&locationid=2&hostname=eapi.pcloud.com");
    expect(asked.origin + asked.pathname).toBe("https://my.pcloud.com/oauth2/authorize");
    expect(hosts).toEqual(["eapi.pcloud.com", "eapi.pcloud.com"]);
    const minted = await data(await handleMintCredential(back.get("storageCredential")!, post({ orgId: ORG, minSeconds: 1200 }), env(d1, app), "r", async () => Promise.reject(new Error("nobody is asked"))));
    expect(minted).toMatchObject({ kind: "oauth", provider: "pcloud", accessToken: "lasting", facts: { accountEmail: "ana@example.com", access: "app", apiHost: "eapi.pcloud.com" } });
    expect(JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_grants").all())).not.toContain("lasting");
  });

  it("sends the app's secret to pCloud only, whatever the address says", async () => {
    for (const host of ["evil.example", "api.pcloud.com.evil.example", "my.pcloud.com"]) {
      const { hosts, back } = await finish(platformDb().d1, `&hostname=${host}`);
      expect([hosts, back.get("connectError")]).toEqual([[], "exchange_failed"]);
    }
  });

  it("notices a refusal that comes as a success", async () => {
    expect((await finish(platformDb().d1, "", { result: 2012, error: "Invalid code" })).back.get("connectError")).toBe("exchange_failed");
  });
});

describe("Azure Blob custody", () => {
  const key = Buffer.alloc(64, 7).toString("base64");
  const sas = "?sv=2021-12-02&sr=c&sp=racwdl&se=2099-01-01T00%3A00%3A00Z&sig=a%2Bb%3D";
  const good = { url: "https://acc.blob.core.windows.net/", account: "acc", container: "my-photos", accountKey: key };

  it.each([["an account key", key], ["a SAS token", sas]])("keeps %s, and shows only where it is for", async (_n, accountKey) => {
    const { raw, d1 } = platformDb();
    const out = await data(await handleStoreCredential(post({ orgId: ORG, actorId: "u", provider: "azure-blob", credentials: { ...good, accountKey } }), env(d1), "r"));
    expect(out.facts).toEqual({ url: "https://acc.blob.core.windows.net", account: "acc", container: "my-photos" });
    expect(JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_grants").all())).not.toContain(accountKey.slice(-12));
    expect(await data(await handleMintCredential(String(out.ref), post({ orgId: ORG }), env(d1), "r"))).toMatchObject({ kind: "account_key", provider: "azure-blob", container: "my-photos", accountKey });
  });

  it("says which field is wrong", async () => {
    const bad = { url: "https://acc.blob.core.windows.net/?sig=x", account: "Acc!", container: "-photos", accountKey: "short" };
    const res = await handleStoreCredential(post({ orgId: ORG, actorId: "u", provider: "azure-blob", credentials: bad }), env(platformDb().d1), "r");
    const { error } = (await res.json()) as { error: { details: { fields: Record<string, unknown> } } };
    expect([res.status, Object.keys(error.details.fields).sort()]).toEqual([400, ["account", "accountKey", "container", "url"]]);
  });
});

describe("which providers can be signed in to", () => {
  const base = { PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test" };
  const all = Object.fromEntries(["GOOGLE_DRIVE", "GOOGLE_PHOTOS", "DROPBOX", "DROPBOX_FULL", "ONEDRIVE", "BOX", "PCLOUD"].flatMap((p) => [[`${p}_CLIENT_ID`, `id-of-${p}`], [`${p}_CLIENT_SECRET`, `secret-of-${p}`]]));
  const none = { "google-drive": [], dropbox: [], onedrive: [], box: [], pcloud: [], "google-photos": [] };
  const both = ["app", "full"];
  const ask = async (over: Record<string, unknown>) => {
    const res = await route(new Request("https://i.internal/v1/internal/storage-oauth/available", { method: "POST", body: "{}" }), env(platformDb().d1, over));
    expect(res.status).toBe(200);
    return res.text();
  };
  const can = async (over: Record<string, unknown>) => (JSON.parse(await ask(over)) as { data: Record<string, string[]> }).data;

  it("none, where no app is registered", async () => {
    expect(await can(base)).toEqual(none);
  });
  it("all, where every app is, without a word of the apps themselves", async () => {
    const text = await ask({ ...base, ...all });
    expect((JSON.parse(text) as { data: unknown }).data).toEqual({ "google-drive": both, dropbox: both, onedrive: both, box: both, pcloud: both, "google-photos": ["pick"] });
    expect(text).not.toMatch(/id-of|secret-of|CLIENT/);
  });
  it("one level of Dropbox, where only that app is registered", async () => {
    expect((await can({ ...base, DROPBOX_CLIENT_ID: "a", DROPBOX_CLIENT_SECRET: "b" })).dropbox).toEqual(["app"]);
    expect((await can({ ...base, DROPBOX_FULL_CLIENT_ID: "a", DROPBOX_FULL_CLIENT_SECRET: "b" })).dropbox).toEqual(["full"]);
  });
  it("none with half of a registration, or without what the way out and back needs", async () => {
    expect(await can({ ...base, BOX_CLIENT_ID: "a" })).toEqual(none);
    for (const missing of ["PUBLIC_API_URL", "CONSOLE_URL", "STORAGE_CREDENTIALS_KEY"]) expect(await can({ ...base, ...all, [missing]: undefined })).toEqual(none);
  });
  it("is asked with POST", async () => {
    expect((await route(new Request("https://i.internal/v1/internal/storage-oauth/available"), env(platformDb().d1, base))).status).toBe(405);
  });
});

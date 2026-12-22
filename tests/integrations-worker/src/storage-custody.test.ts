import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  handleGoogleCallback,
  handleGoogleStart,
  handleMintCredential,
  handleRevokeCredential,
  handleStoreCredential,
  validateS3,
} from "@integrations-worker/storage-custody";
import type { Env } from "@integrations-worker/env";

// The custody migration on real SQLite (node:sqlite), behind a small D1 shim.
type Db = { exec(sql: string): void; prepare(sql: string): { run(...p: unknown[]): { changes: number | bigint }; all(...p: unknown[]): unknown[] } };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (p: string) => Db };
const MIGRATION = resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/src/migrations/200_integrations_storage_credentials/up.sql");

function platformDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(MIGRATION, "utf8"));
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
    const dump = JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_credentials").all());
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
    expect(raw.prepare("SELECT count(*) AS n FROM integrations_storage_credentials").all()).toEqual([{ n: 0 }]);
  });
});

describe("Google Drive OAuth", () => {
  const google = { GOOGLE_DRIVE_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_DRIVE_CLIENT_SECRET: "csecret", PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test" };

  it("is 409 provider_not_configured until the owner registers a client", async () => {
    const { d1 } = platformDb();
    const res = await handleGoogleStart(post({ orgId: ORG, actorId: "u" }), env(d1), "r");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("provider_not_configured");
  });

  async function start(d1: D1Database) {
    const { url } = await data(await handleGoogleStart(post({ orgId: ORG, actorId: "usr_1", returnTo: "/storage/connections" }), env(d1, google), "r"));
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
    expect(JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_oauth_states").all())).not.toContain(state);
  });

  it("exchanges the code once, stores the refresh token encrypted, and returns to the console with the ref", async () => {
    const { raw, d1 } = platformDb();
    const state = (await start(d1)).searchParams.get("state")!;
    const idToken = `x.${btoa(JSON.stringify({ email: "me@example.com" }))}.y`;
    const google200 = async () => Response.json({ refresh_token: "1//refresh-secret", id_token: idToken });
    const cb = (s: string) => new Request(`https://api.test/ingress/google-drive/callback?code=abc&state=${s}`);
    const res = await handleGoogleCallback(cb(state), env(d1, google), "r", google200);
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://console.test/storage/connections");
    expect(loc.searchParams.get("storageCredential")).toMatch(/^isc_/);
    const dump = JSON.stringify(raw.prepare("SELECT * FROM integrations_storage_credentials").all());
    expect(dump).not.toContain("refresh-secret");
    expect(dump).toContain("me@example.com");
    // Single use.
    expect((await handleGoogleCallback(cb(state), env(d1, google), "r", google200)).status).toBe(400);
  });

  it("refuses a forged state", async () => {
    const { d1 } = platformDb();
    const res = await handleGoogleCallback(new Request(`https://api.test/cb?code=abc&state=${"f".repeat(64)}`), env(d1, google), "r", async () => Response.json({}));
    expect(res.status).toBe(400);
  });

  it("mints a fresh access token from the stored grant", async () => {
    const { d1 } = platformDb();
    const state = (await start(d1)).searchParams.get("state")!;
    const res = await handleGoogleCallback(new Request(`https://api.test/cb?code=abc&state=${state}`), env(d1, google), "r", async () => Response.json({ refresh_token: "1//r" }));
    const ref = new URL(res.headers.get("location")!).searchParams.get("storageCredential")!;
    const sent: string[] = [];
    const minted = await data(
      await handleMintCredential(ref, post({ orgId: ORG }), env(d1, google), "r", async (_u, init) => (sent.push(String(init?.body)), Response.json({ access_token: "ya29.fresh", expires_in: 3599 }))),
    );
    expect(minted).toMatchObject({ kind: "oauth", accessToken: "ya29.fresh", expiresIn: 3599 });
    expect(sent[0]).toContain("refresh_token=1%2F%2Fr");
  });
});

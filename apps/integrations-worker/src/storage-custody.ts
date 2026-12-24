import { createSqlExecutor } from "@saas/db/d1";
import { endingWorkspace } from "@saas/db/erasure";
import { createEncryptionAdapter, type CiphertextEnvelope, type EncryptionAdapter } from "./encryption.js";
import { errorResponse, successResponse } from "./http.js";
import type { Env } from "./env.js";
import type { OAuthAvailability } from "@saas/contracts/photos";
import { OAUTH_PROVIDERS, oauthProvider, type OAuthProvider, type TokenAnswer } from "./storage-oauth-providers.js";

// Storage credential custody (photos design §4, PX-12). storage-hub-worker
// stores a credential once, gets an opaque ref (isc_…), and mints a usable
// credential per call; nothing outside this worker sees a stored secret. These
// routes are internal: api-edge does not forward /v1/internal/…, so only a
// service binding reaches them. The OAuth callbacks are the only public paths
// (/ingress/{provider}/callback), authenticated by a single-use state.

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const STATE_TTL_MS = 10 * 60 * 1000;
const REF_RE = /^isc_[0-9a-f]{32}$/;
const ORG_RE = /^org_[0-9a-f]{32}$/;

interface Row {
  id: string;
  org_id: string;
  provider: string;
  kind: "s3_keys" | "basic" | "account_key" | "oauth_refresh" | "oauth_token";
  envelope: string;
  facts: string;
  access_envelope: string | null;
  access_expires_at: number | null;
  version: number;
  status: string;
  created_by: string;
}

function newRef(): string {
  return `isc_${crypto.randomUUID().replace(/-/g, "")}`;
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function cipher(env: Env): Promise<EncryptionAdapter | null> {
  return createEncryptionAdapter(env.STORAGE_CREDENTIALS_KEY);
}

/** Validates an S3-compatible credential; returns the problems, if any. */
export function validateS3(c: Record<string, unknown>): Record<string, string[]> {
  const errs: Record<string, string[]> = {};
  try {
    const u = new URL(String(c.endpoint ?? ""));
    if (u.protocol !== "https:") errs.endpoint = ["Must be an https URL"];
  } catch {
    errs.endpoint = ["Must be an https URL"];
  }
  if (typeof c.bucket !== "string" || !/^[a-z0-9][a-z0-9.\-]{1,61}[a-z0-9]$/.test(c.bucket)) errs.bucket = ["Not a valid bucket name"];
  if (c.region !== undefined && (typeof c.region !== "string" || !/^[a-z0-9-]{1,32}$/.test(c.region))) errs.region = ["Not a valid region"];
  if (typeof c.accessKeyId !== "string" || c.accessKeyId.length < 4 || c.accessKeyId.length > 256) errs.accessKeyId = ["Required"];
  if (typeof c.secretAccessKey !== "string" || c.secretAccessKey.length < 8 || c.secretAccessKey.length > 512) errs.secretAccessKey = ["Required"];
  return errs;
}

/** Validates a WebDAV sign-in; returns the problems, if any. */
export function validateWebDav(c: Record<string, unknown>): Record<string, string[]> {
  const errs: Record<string, string[]> = {};
  try {
    const u = new URL(String(c.url ?? ""));
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) errs.url = ["Must be an https address, without a user name in it"];
  } catch {
    errs.url = ["Must be an https address"];
  }
  // Basic auth ends the name at the first colon.
  if (typeof c.username !== "string" || !c.username || c.username.length > 256 || c.username.includes(":")) errs.username = ["Required, without a colon"];
  if (typeof c.password !== "string" || !c.password || c.password.length > 1024) errs.password = ["Required"];
  return errs;
}

/** Validates an Azure Blob container with an account key or a SAS token; returns the problems, if any. */
export function validateAzure(c: Record<string, unknown>): Record<string, string[]> {
  const errs: Record<string, string[]> = {};
  try {
    const u = new URL(String(c.url ?? ""));
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) errs.url = ["Must be an https address, without a token in it"];
  } catch {
    errs.url = ["Must be an https address"];
  }
  if (typeof c.account !== "string" || !/^[a-z0-9]{3,24}$/.test(c.account)) errs.account = ["3 to 24 lower-case letters and digits"];
  if (typeof c.container !== "string" || !/^[a-z0-9](?:-?[a-z0-9]){2,62}$/.test(c.container) || c.container.length > 63) errs.container = ["Not a valid container name"];
  const key = typeof c.accountKey === "string" ? c.accountKey.trim() : "";
  const sas = /(^|[?&])sig=[^&]+/.test(key) && /(^|[?&])sv=/.test(key) && !/\s/.test(key);
  if (key.length > 1024 || !(sas || /^[A-Za-z0-9+/]{86}==$/.test(key))) errs.accountKey = ["Must be an account key or a SAS token"];
  return errs;
}

/** Providers whose credential is typed in: how it is checked, kept, and described without its secrets. */
interface KeyProvider {
  kind: Row["kind"];
  validate(c: Record<string, unknown>): Record<string, string[]>;
  secret(c: Record<string, unknown>): Record<string, string>;
  facts(s: Record<string, string>): Record<string, string>;
}

const KEY_PROVIDERS: Record<string, KeyProvider> = {
  "s3-compatible": {
    kind: "s3_keys",
    validate: validateS3,
    secret: (c) => ({
      endpoint: String(c.endpoint).replace(/\/+$/, ""),
      bucket: String(c.bucket),
      region: typeof c.region === "string" ? c.region : "auto",
      accessKeyId: String(c.accessKeyId),
      secretAccessKey: String(c.secretAccessKey),
    }),
    facts: (s) => ({ endpoint: s.endpoint!, bucket: s.bucket!, region: s.region!, accessKeyIdHint: `…${s.accessKeyId!.slice(-4)}` }),
  },
  "azure-blob": {
    kind: "account_key",
    validate: validateAzure,
    secret: (c) => ({ url: String(c.url).replace(/\/+$/, ""), account: String(c.account), container: String(c.container), accountKey: String(c.accountKey).trim() }),
    facts: (s) => ({ url: s.url!, account: s.account!, container: s.container! }),
  },
  webdav: {
    kind: "basic",
    validate: validateWebDav,
    secret: (c) => ({ url: String(c.url).replace(/\/+$/, ""), username: String(c.username), password: String(c.password) }),
    facts: (s) => ({ url: s.url!, username: s.username! }),
  },
};

async function store(env: Env, v: { orgId: string; provider: string; kind: Row["kind"]; secret: unknown; facts: Record<string, unknown>; actorId: string }): Promise<string> {
  const enc = await cipher(env);
  if (!enc) throw new Error("STORAGE_CREDENTIALS_KEY is not configured");
  const envelope = await enc.encrypt(JSON.stringify(v.secret));
  const ref = newRef();
  await env.PLATFORM_DB!.prepare(
    "INSERT INTO integrations_storage_grants (id, org_id, provider, kind, envelope, facts, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(ref, v.orgId, v.provider, v.kind, JSON.stringify(envelope), JSON.stringify(v.facts), v.actorId)
    .run();
  return ref;
}

async function load(env: Env, ref: string, orgId: string): Promise<Row | null> {
  return env.PLATFORM_DB!.prepare("SELECT * FROM integrations_storage_grants WHERE id = ? AND org_id = ? AND status = 'active'")
    .bind(ref, orgId)
    .first<Row>();
}

function ready(env: Env, requestId: string): Response | null {
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  if (!env.STORAGE_CREDENTIALS_KEY) return errorResponse("internal_error", "Credential custody is not configured", 503, requestId);
  return null;
}

/** POST /v1/internal/storage-credentials {orgId, provider, actorId, credentials} */
export async function handleStoreCredential(request: Request, env: Env, requestId: string): Promise<Response> {
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.orgId !== "string" || !ORG_RE.test(body.orgId) || typeof body.actorId !== "string") {
    return errorResponse("validation_failed", "orgId and actorId are required", 400, requestId);
  }
  const id = String(body.provider);
  const keys = Object.hasOwn(KEY_PROVIDERS, id) ? KEY_PROVIDERS[id]! : null;
  if (!keys) return errorResponse("validation_failed", `Only ${Object.keys(KEY_PROVIDERS).join(" and ")} credentials are stored directly; the other providers connect by OAuth`, 400, requestId);
  const c = (body.credentials ?? {}) as Record<string, unknown>;
  const errs = keys.validate(c);
  if (Object.keys(errs).length) return errorResponse("validation_failed", "Invalid credentials", 400, requestId, { fields: errs });
  const secret = keys.secret(c);
  const facts = keys.facts(secret);
  const ref = await store(env, { orgId: body.orgId, provider: id, kind: keys.kind, secret, facts, actorId: body.actorId });
  return successResponse({ ref, provider: id, facts }, requestId, 201);
}

/** POST /v1/internal/storage-credentials/{ref}/mint {orgId, minSeconds?}: a usable credential, for one call or for that long. */
export async function handleMintCredential(ref: string, request: Request, env: Env, requestId: string, fetchFn: FetchLike = (i, init) => fetch(i, init)): Promise<Response> {
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  const body = (await request.json().catch(() => null)) as { orgId?: unknown; minSeconds?: unknown } | null;
  if (!REF_RE.test(ref) || typeof body?.orgId !== "string") return errorResponse("validation_failed", "ref and orgId are required", 400, requestId);
  // Most tokens live an hour; asking for more than half of that would refresh them all the time.
  const minLife = typeof body.minSeconds === "number" ? Math.min(MAX_ASKED_LIFE_MS, Math.max(MIN_LIFE_MS, body.minSeconds * 1000)) : MIN_LIFE_MS;
  const row = await load(env, ref, body.orgId);
  if (!row) return errorResponse("not_found", "No such credential", 404, requestId);
  const secret = JSON.parse(await (await cipher(env))!.decrypt(JSON.parse(row.envelope) as CiphertextEnvelope)) as Record<string, string>;
  const facts = JSON.parse(row.facts) as Record<string, unknown>;
  // A token without an end; the provider says so itself when it is taken back.
  if (row.kind === "oauth_token") return successResponse({ kind: "oauth", provider: row.provider, facts, accessToken: secret.accessToken, expiresIn: LASTING_SECONDS }, requestId);
  if (row.kind !== "oauth_refresh") {
    return successResponse({ kind: row.kind === "s3_keys" ? "s3" : row.kind, provider: row.provider, facts, ...secret }, requestId);
  }
  const provider = oauthProvider(row.provider);
  const client = provider?.client(env, String(facts.access ?? "app"));
  if (!provider || !client) return notConfigured(provider?.displayName ?? row.provider, requestId);
  const token = await accessToken(env, provider, client, row, secret.refreshToken!, fetchFn, minLife);
  if ("error" in token) {
    return token.error === "refused"
      ? errorResponse("connection_tripped", `${provider.displayName} refused the stored grant; reconnect it`, 409, requestId)
      : errorResponse("provider_unavailable", `${provider.displayName} did not answer`, 503, requestId);
  }
  return successResponse({ kind: "oauth", provider: row.provider, facts, accessToken: token.accessToken, createdBy: row.created_by, expiresIn: Math.max(1, Math.round((token.expiresAt - Date.now()) / 1000)) }, requestId);
}

function notConfigured(name: string, requestId: string): Response {
  return errorResponse("provider_not_configured", `${name} is not configured on this environment`, 409, requestId);
}

type Access = { accessToken: string; expiresAt: number };

/** A token is handed out only while it has this long to live, so one call can finish with it. */
const MIN_LIFE_MS = 5 * 60 * 1000;
const MAX_ASKED_LIFE_MS = 30 * 60 * 1000;
const LASTING_SECONDS = 365 * 24 * 60 * 60;
const LOCK_MS = 20 * 1000;

/**
 * The grant's access token: the stored one while it lasts, or a new one.
 *
 * Some providers replace the refresh token each time it is used and refuse the
 * old one, so two callers must never refresh at once: one takes a short lock,
 * the others wait for its result. The new refresh token is stored before the
 * access token is handed out.
 */
async function accessToken(env: Env, provider: OAuthProvider, client: { id: string; secret: string }, first: Row, refreshToken: string, fetchFn: FetchLike, minLife: number): Promise<Access | { error: "refused" | "unavailable" }> {
  const db = env.PLATFORM_DB!;
  const enc = (await cipher(env))!;
  let row = first;
  for (let wait = 0; ; wait++) {
    if (row.access_envelope && (row.access_expires_at ?? 0) > Date.now() + minLife) {
      return { accessToken: await enc.decrypt(JSON.parse(row.access_envelope) as CiphertextEnvelope), expiresAt: row.access_expires_at! };
    }
    const now = Date.now();
    const lock = await db
      .prepare("UPDATE integrations_storage_grants SET refresh_lock_until = ? WHERE id = ? AND version = ? AND status = 'active' AND refresh_lock_until < ?")
      .bind(now + LOCK_MS, row.id, row.version, now)
      .run();
    if ((lock.meta.changes ?? 0) > 0) break;
    if (wait >= 50) return { error: "unavailable" };
    await new Promise((r) => setTimeout(r, 200));
    const again = await load(env, row.id, row.org_id);
    if (!again) return { error: "refused" };
    row = again;
  }
  // The lock was taken on this version, so this is the current refresh token.
  const current = row === first ? refreshToken : (JSON.parse(await enc.decrypt(JSON.parse(row.envelope) as CiphertextEnvelope)) as { refreshToken: string }).refreshToken;
  const unlock = () => db.prepare("UPDATE integrations_storage_grants SET refresh_lock_until = 0 WHERE id = ? AND version = ?").bind(row.id, row.version).run();

  let res: Response;
  let t: TokenAnswer;
  try {
    res = await fetchFn(provider.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: client.id, client_secret: client.secret, refresh_token: current }).toString(),
    });
    t = (await res.json().catch(() => ({}))) as TokenAnswer;
  } catch {
    await unlock();
    return { error: "unavailable" };
  }
  if (!res.ok || !t.access_token) {
    await unlock();
    // Only the provider saying so means the grant is gone; anything else may pass.
    return { error: t.error === "invalid_grant" || t.error === "interaction_required" ? "refused" : "unavailable" };
  }
  const expiresAt = Date.now() + (t.expires_in ?? 3600) * 1000;
  const envelope = t.refresh_token && t.refresh_token !== current ? JSON.stringify(await enc.encrypt(JSON.stringify({ refreshToken: t.refresh_token }))) : row.envelope;
  await db
    .prepare(
      "UPDATE integrations_storage_grants SET envelope = ?, access_envelope = ?, access_expires_at = ?, version = version + 1, refresh_lock_until = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND version = ?",
    )
    .bind(envelope, JSON.stringify(await enc.encrypt(t.access_token)), expiresAt, row.id, row.version)
    .run();
  return { accessToken: t.access_token, expiresAt };
}

/** POST /v1/internal/storage-credentials/{ref}/revoke {orgId} */
export async function handleRevokeCredential(ref: string, request: Request, env: Env, requestId: string): Promise<Response> {
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const body = (await request.json().catch(() => null)) as { orgId?: unknown } | null;
  if (!REF_RE.test(ref) || typeof body?.orgId !== "string") return errorResponse("validation_failed", "ref and orgId are required", 400, requestId);
  const r = await env.PLATFORM_DB.prepare(
    // A sign-in for an import is over with it, so nothing of it stays.
    "UPDATE integrations_storage_grants SET status = 'revoked', envelope = CASE provider WHEN 'google-photos' THEN '{}' ELSE envelope END, access_envelope = NULL, access_expires_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND org_id = ? AND status = 'active'",
  )
    .bind(ref, body.orgId)
    .run();
  return (r.meta.changes ?? 0) > 0 ? successResponse({ ref, status: "revoked" }, requestId) : errorResponse("not_found", "No such credential", 404, requestId);
}

/** Grants taken back in one call. */
const TAKEN_BACK = 20;
const TAKE_BACK_MS = 10_000;

/**
 * POST /v1/internal/storage-grants/{org}:ended, from identity-worker: the
 * workspace ends with its account (PXN-2), so what its person gave at Google,
 * Dropbox or Box is taken back there. As well as it goes: the rows are deleted
 * next, whatever comes of this. Not where another workspace has the same account,
 * for that would lose it too. Microsoft and pCloud document no such call for one
 * app; keys and passwords end only where they were made.
 */
export async function handleGrantsEnded(org: string, request: Request, env: Env, requestId: string, fetchFn: FetchLike = (i, init) => fetch(i, init)): Promise<Response> {
  if (request.method !== "POST" || request.headers.get("x-internal-actor") !== "identity-worker") return errorResponse("not_found", "Not found", 404, requestId);
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  const uuid = org.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  if (!(await endingWorkspace(createSqlExecutor(env.PLATFORM_DB!), uuid, new Date()))) return errorResponse("precondition_failed", "No deleted account says so", 409, requestId);
  const rows = await env.PLATFORM_DB!.prepare(
    `SELECT g.* FROM integrations_storage_grants g WHERE g.org_id = ?1 AND g.status = 'active' AND g.kind = 'oauth_refresh'
       AND json_extract(g.facts, '$.accountEmail') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM integrations_storage_grants o WHERE o.org_id <> ?1 AND o.status = 'active' AND o.provider = g.provider AND lower(json_extract(o.facts, '$.accountEmail')) = lower(json_extract(g.facts, '$.accountEmail')))
     LIMIT ${TAKEN_BACK}`,
  ).bind(org).all<Row>();
  const enc = (await cipher(env))!;
  const timed: FetchLike = (i, init) => fetchFn(i, { ...init, signal: AbortSignal.timeout(TAKE_BACK_MS) });
  let [taken, not] = [0, 0];
  await Promise.all(rows.results.map(async (row) => {
    try {
      const provider = oauthProvider(row.provider);
      const client = provider?.client(env, String((JSON.parse(row.facts) as { access?: unknown }).access ?? "app"));
      if (!provider?.takeBack || !client) return void not++;
      const { refreshToken } = JSON.parse(await enc.decrypt(JSON.parse(row.envelope) as CiphertextEnvelope)) as { refreshToken: string };
      const accessTokenNow = async () => {
        const t = await accessToken(env, provider, client, row, refreshToken, timed, 0);
        return "error" in t ? null : t.accessToken;
      };
      if (await provider.takeBack({ refreshToken, accessToken: accessTokenNow }, client, timed)) taken++;
      else not++;
    } catch {
      not++;
    }
  }));
  if (not) console.warn(JSON.stringify({ level: "warn", msg: "grants of a deleted account were not taken back", count: not, requestId }));
  return successResponse({ done: true, taken, not }, requestId);
}

/** Microsoft answers with full or short names, in either case. */
const scopeName = (s: string): string => s.replace(/^https:\/\/graph\.microsoft\.com\//i, "").toLowerCase();

const redirectUri = (env: Env, provider: OAuthProvider): string => `${env.PUBLIC_API_URL!.replace(/\/+$/, "")}/ingress/${provider.id}/callback`;

const base64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * POST /v1/internal/storage-oauth/available: which access levels of each
 * provider can be signed in to. Only when all that a sign-in needs is there, on
 * the way out and back; what is missing is nobody's business but the owner's.
 */
export function handleOAuthAvailable(env: Env, requestId: string): Response {
  const able = Boolean(env.PLATFORM_DB && env.STORAGE_CREDENTIALS_KEY && env.PUBLIC_API_URL && env.CONSOLE_URL);
  const data: OAuthAvailability = Object.fromEntries(Object.values(OAUTH_PROVIDERS).map((p) => [p.id, able ? Object.keys(p.access).filter((a) => p.client(env, a) !== null) : []]));
  return successResponse(data, requestId);
}

/** POST /v1/internal/storage-oauth/{provider}/start {orgId, actorId, access?, returnTo}: the consent URL. */
export async function handleOAuthStart(providerId: string, request: Request, env: Env, requestId: string): Promise<Response> {
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  const provider = oauthProvider(providerId);
  if (!provider) return errorResponse("validation_failed", "Not a provider that connects by OAuth", 400, requestId);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.orgId !== "string" || !ORG_RE.test(body.orgId) || typeof body.actorId !== "string") {
    return errorResponse("validation_failed", "orgId and actorId are required", 400, requestId);
  }
  const access = body.access === undefined ? Object.keys(provider.access)[0]! : String(body.access);
  const scopes = Object.hasOwn(provider.access, access) ? provider.access[access]! : null;
  if (!scopes) return errorResponse("validation_failed", `access is ${Object.keys(provider.access).join(" or ")}`, 400, requestId);
  const client = provider.client(env, access);
  if (!client || !env.PUBLIC_API_URL) return notConfigured(provider.displayName, requestId);
  const returnTo = typeof body.returnTo === "string" && /^\/(?!\/)[A-Za-z0-9/_\-?=&.]*$/.test(body.returnTo) ? body.returnTo : "/storage/connections";
  const state = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, "");
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  await env.PLATFORM_DB!.prepare(
    "INSERT INTO integrations_storage_connects (state_hash, org_id, provider, access, code_verifier, created_by, return_to, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(await sha256Hex(state), body.orgId, provider.id, access, verifier, body.actorId, returnTo, Date.now() + STATE_TTL_MS)
    .run();
  const url = new URL(provider.authorizeUrl);
  url.search = new URLSearchParams({
    client_id: client.id,
    redirect_uri: redirectUri(env, provider),
    response_type: "code",
    ...(scopes.length ? { scope: scopes.join(" ") } : {}),
    ...(provider.pkce ? { code_challenge: challenge, code_challenge_method: "S256" } : {}),
    ...provider.params,
    state,
  }).toString();
  return successResponse({ url: url.toString() }, requestId);
}

function consoleRedirect(env: Env, path: string, params: Record<string, string>): Response {
  const base = (env.CONSOLE_URL ?? "").replace(/\/+$/, "");
  const u = new URL(`${base || "https://invalid.example"}${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return Response.redirect(u.toString(), 302);
}

/** GET /ingress/{provider}/callback?code&state: the browser returns from the provider. */
export async function handleOAuthCallback(providerId: string, request: Request, env: Env, requestId: string, fetchFn: FetchLike = (i, init) => fetch(i, init)): Promise<Response> {
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code");
  if (!/^[0-9a-f]{64}$/.test(state)) return errorResponse("validation_failed", "Invalid state", 400, requestId);
  // Single use: taken out as it is read, whatever happens next.
  const row = await env.PLATFORM_DB!.prepare("DELETE FROM integrations_storage_connects WHERE state_hash = ? RETURNING *").bind(await sha256Hex(state)).first<{
    org_id: string;
    provider: string;
    access: string;
    code_verifier: string;
    created_by: string;
    return_to: string;
    expires_at: number;
  }>();
  if (!row || row.expires_at < Date.now() || row.provider !== providerId) return errorResponse("validation_failed", "This connect link has expired; start again", 400, requestId);
  const provider = oauthProvider(providerId)!;
  const back = (params: Record<string, string>) => consoleRedirect(env, row.return_to, { ...params, provider: provider.id });
  if (!code) return back({ connectError: "denied" });
  const client = provider.client(env, row.access);
  if (!client || !env.PUBLIC_API_URL) return notConfigured(provider.displayName, requestId);
  const apiHost = provider.apiHost ? provider.apiHost(url.searchParams) : null;
  if (provider.apiHost && !apiHost) return back({ connectError: "exchange_failed" });
  const tokenUrl = new URL(provider.tokenUrl);
  if (apiHost) tokenUrl.host = apiHost;
  let res: Response;
  let t: TokenAnswer;
  try {
    res = await fetchFn(tokenUrl.toString(), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: client.id,
        client_secret: client.secret,
        redirect_uri: redirectUri(env, provider),
        ...(provider.pkce ? { code_verifier: row.code_verifier } : {}),
      }).toString(),
    });
    t = (await res.json().catch(() => ({}))) as TokenAnswer;
  } catch {
    return back({ connectError: "exchange_failed" });
  }
  if (!res.ok || !(provider.lasting ? t.access_token : t.refresh_token)) return back({ connectError: "exchange_failed" });
  // A person can untick what was asked for; a grant without it would only fail later.
  const granted = typeof t.scope === "string" ? t.scope.split(/\s+/).map(scopeName) : null;
  if (granted && provider.required(row.access).some((s) => !granted.includes(scopeName(s)))) return back({ connectError: "scope" });
  const ref = await store(env, {
    orgId: row.org_id,
    provider: provider.id,
    kind: provider.lasting ? "oauth_token" : "oauth_refresh",
    secret: provider.lasting ? { accessToken: t.access_token } : { refreshToken: t.refresh_token },
    facts: { ...(await provider.identify(t, fetchFn, apiHost).catch(() => ({}))), access: row.access, ...(apiHost ? { apiHost } : {}) },
    actorId: row.created_by,
  });
  return back({ storageCredential: ref });
}

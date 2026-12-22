import { createEncryptionAdapter, type CiphertextEnvelope, type EncryptionAdapter } from "./encryption.js";
import { errorResponse, successResponse } from "./http.js";
import type { Env } from "./env.js";

// Storage credential custody (photos design §4, PX-12). storage-hub-worker
// stores a credential once, gets an opaque ref (isc_…), and mints a usable
// credential per call; nothing outside this worker sees a stored secret. These
// routes are internal: api-edge does not forward /v1/internal/…, so only a
// service binding reaches them. The Google OAuth callback is the one public
// path (/ingress/google-drive/callback), authenticated by its single-use state.

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const STORAGE_PROVIDERS = ["s3-compatible", "google-drive"] as const;
export type StorageProvider = (typeof STORAGE_PROVIDERS)[number];

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
// drive.file: only files the app creates or the user opens with it; enough
// for a PixelRoll folder, and the least-privileged Drive scope (risk PX-H).
const GOOGLE_SCOPES = "https://www.googleapis.com/auth/drive.file openid email";
const STATE_TTL_MS = 10 * 60 * 1000;
const REF_RE = /^isc_[0-9a-f]{32}$/;
const ORG_RE = /^org_[0-9a-f]{32}$/;

interface S3Secret {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

interface Row {
  id: string;
  org_id: string;
  provider: StorageProvider;
  kind: "s3_keys" | "oauth_refresh";
  envelope: string;
  facts: string;
  status: string;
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

async function store(env: Env, v: { orgId: string; provider: StorageProvider; kind: Row["kind"]; secret: unknown; facts: Record<string, unknown>; actorId: string }): Promise<string> {
  const enc = await cipher(env);
  if (!enc) throw new Error("STORAGE_CREDENTIALS_KEY is not configured");
  const envelope = await enc.encrypt(JSON.stringify(v.secret));
  const ref = newRef();
  await env.PLATFORM_DB!.prepare(
    "INSERT INTO integrations_storage_credentials (id, org_id, provider, kind, envelope, facts, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(ref, v.orgId, v.provider, v.kind, JSON.stringify(envelope), JSON.stringify(v.facts), v.actorId)
    .run();
  return ref;
}

async function load(env: Env, ref: string, orgId: string): Promise<Row | null> {
  return env.PLATFORM_DB!.prepare("SELECT * FROM integrations_storage_credentials WHERE id = ? AND org_id = ? AND status = 'active'")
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
  if (body.provider !== "s3-compatible") {
    return errorResponse("validation_failed", "Only s3-compatible credentials are stored directly; google-drive connects by OAuth", 400, requestId);
  }
  const c = (body.credentials ?? {}) as Record<string, unknown>;
  const errs = validateS3(c);
  if (Object.keys(errs).length) return errorResponse("validation_failed", "Invalid credentials", 400, requestId, { fields: errs });
  const secret: S3Secret = {
    endpoint: String(c.endpoint).replace(/\/+$/, ""),
    bucket: String(c.bucket),
    region: typeof c.region === "string" ? c.region : "auto",
    accessKeyId: String(c.accessKeyId),
    secretAccessKey: String(c.secretAccessKey),
  };
  const facts = { endpoint: secret.endpoint, bucket: secret.bucket, region: secret.region, accessKeyIdHint: `…${secret.accessKeyId.slice(-4)}` };
  const ref = await store(env, { orgId: body.orgId, provider: "s3-compatible", kind: "s3_keys", secret, facts, actorId: body.actorId });
  return successResponse({ ref, provider: "s3-compatible", facts }, requestId, 201);
}

/** POST /v1/internal/storage-credentials/{ref}/mint {orgId}: a usable credential, for one call. */
export async function handleMintCredential(ref: string, request: Request, env: Env, requestId: string, fetchFn: FetchLike = (i, init) => fetch(i, init)): Promise<Response> {
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  const body = (await request.json().catch(() => null)) as { orgId?: unknown } | null;
  if (!REF_RE.test(ref) || typeof body?.orgId !== "string") return errorResponse("validation_failed", "ref and orgId are required", 400, requestId);
  const row = await load(env, ref, body.orgId);
  if (!row) return errorResponse("not_found", "No such credential", 404, requestId);
  const secret = JSON.parse(await (await cipher(env))!.decrypt(JSON.parse(row.envelope) as CiphertextEnvelope)) as Record<string, string>;
  const facts = JSON.parse(row.facts) as Record<string, unknown>;
  if (row.kind === "s3_keys") {
    return successResponse({ kind: "s3", provider: row.provider, facts, ...secret }, requestId);
  }
  if (!env.GOOGLE_DRIVE_CLIENT_ID || !env.GOOGLE_DRIVE_CLIENT_SECRET) {
    return errorResponse("provider_not_configured", "Google Drive is not configured on this environment", 409, requestId);
  }
  const res = await fetchFn(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: env.GOOGLE_DRIVE_CLIENT_ID,
      client_secret: env.GOOGLE_DRIVE_CLIENT_SECRET,
      refresh_token: secret.refreshToken!,
    }).toString(),
  });
  if (!res.ok) return errorResponse("connection_tripped", "Google refused the stored grant; reconnect Google Drive", 409, requestId);
  const t = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!t.access_token) return errorResponse("connection_tripped", "Google returned no access token", 409, requestId);
  return successResponse({ kind: "oauth", provider: row.provider, facts, accessToken: t.access_token, expiresIn: t.expires_in ?? 3600 }, requestId);
}

/** POST /v1/internal/storage-credentials/{ref}/revoke {orgId} */
export async function handleRevokeCredential(ref: string, request: Request, env: Env, requestId: string): Promise<Response> {
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const body = (await request.json().catch(() => null)) as { orgId?: unknown } | null;
  if (!REF_RE.test(ref) || typeof body?.orgId !== "string") return errorResponse("validation_failed", "ref and orgId are required", 400, requestId);
  const r = await env.PLATFORM_DB.prepare(
    "UPDATE integrations_storage_credentials SET status = 'revoked', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND org_id = ? AND status = 'active'",
  )
    .bind(ref, body.orgId)
    .run();
  return (r.meta.changes ?? 0) > 0 ? successResponse({ ref, status: "revoked" }, requestId) : errorResponse("not_found", "No such credential", 404, requestId);
}

/** POST /v1/internal/storage-oauth/google-drive/start {orgId, actorId, returnTo}: the consent URL. */
export async function handleGoogleStart(request: Request, env: Env, requestId: string): Promise<Response> {
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  if (!env.GOOGLE_DRIVE_CLIENT_ID || !env.GOOGLE_DRIVE_CLIENT_SECRET || !env.PUBLIC_API_URL) {
    return errorResponse("provider_not_configured", "Google Drive is not configured on this environment", 409, requestId);
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.orgId !== "string" || !ORG_RE.test(body.orgId) || typeof body.actorId !== "string") {
    return errorResponse("validation_failed", "orgId and actorId are required", 400, requestId);
  }
  const returnTo = typeof body.returnTo === "string" && /^\/[A-Za-z0-9/_\-?=&.]*$/.test(body.returnTo) ? body.returnTo : "/storage/connections";
  const state = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, "");
  await env.PLATFORM_DB!.prepare(
    "INSERT INTO integrations_storage_oauth_states (state_hash, org_id, provider, created_by, return_to, expires_at) VALUES (?, ?, 'google-drive', ?, ?, ?)",
  )
    .bind(await sha256Hex(state), body.orgId, body.actorId, returnTo, Date.now() + STATE_TTL_MS)
    .run();
  const url = new URL(GOOGLE_AUTH);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_DRIVE_CLIENT_ID,
    redirect_uri: `${env.PUBLIC_API_URL.replace(/\/+$/, "")}/ingress/google-drive/callback`,
    response_type: "code",
    scope: GOOGLE_SCOPES,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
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

/** GET /ingress/google-drive/callback?code&state: the browser returns from Google. */
export async function handleGoogleCallback(request: Request, env: Env, requestId: string, fetchFn: FetchLike = (i, init) => fetch(i, init)): Promise<Response> {
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code");
  if (!/^[0-9a-f]{64}$/.test(state)) return errorResponse("validation_failed", "Invalid state", 400, requestId);
  const hash = await sha256Hex(state);
  const row = await env.PLATFORM_DB!.prepare("SELECT * FROM integrations_storage_oauth_states WHERE state_hash = ?").bind(hash).first<{
    org_id: string;
    created_by: string;
    return_to: string;
    expires_at: number;
  }>();
  // Single use: burned whatever happens next.
  await env.PLATFORM_DB!.prepare("DELETE FROM integrations_storage_oauth_states WHERE state_hash = ?").bind(hash).run();
  if (!row || row.expires_at < Date.now()) return errorResponse("validation_failed", "This connect link has expired; start again", 400, requestId);
  if (!code) return consoleRedirect(env, row.return_to, { connectError: url.searchParams.get("error") ?? "denied" });
  if (!env.GOOGLE_DRIVE_CLIENT_ID || !env.GOOGLE_DRIVE_CLIENT_SECRET || !env.PUBLIC_API_URL) {
    return errorResponse("provider_not_configured", "Google Drive is not configured on this environment", 409, requestId);
  }
  const res = await fetchFn(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: env.GOOGLE_DRIVE_CLIENT_ID,
      client_secret: env.GOOGLE_DRIVE_CLIENT_SECRET,
      redirect_uri: `${env.PUBLIC_API_URL.replace(/\/+$/, "")}/ingress/google-drive/callback`,
    }).toString(),
  });
  const t = (await res.json().catch(() => ({}))) as { refresh_token?: string; id_token?: string };
  if (!res.ok || !t.refresh_token) return consoleRedirect(env, row.return_to, { connectError: "exchange_failed" });
  let email: string | undefined;
  try {
    const payload = JSON.parse(atob(t.id_token!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { email?: string };
    email = payload.email;
  } catch {
    email = undefined;
  }
  const ref = await store(env, {
    orgId: row.org_id,
    provider: "google-drive",
    kind: "oauth_refresh",
    secret: { refreshToken: t.refresh_token },
    facts: email ? { accountEmail: email } : {},
    actorId: row.created_by,
  });
  return consoleRedirect(env, row.return_to, { storageCredential: ref, provider: "google-drive" });
}

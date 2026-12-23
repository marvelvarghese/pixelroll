import { createEncryptionAdapter, type CiphertextEnvelope } from "./encryption.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";

// Custody of the keys photos-worker needs: a model's (ai-integrations design
// §4, PXI-1), and that of a server photos are imported from (import design §4,
// PXM-2). It stores a key once, gets an opaque ref, and mints it for each run;
// nothing outside this worker keeps it. Internal routes, like the storage ones
// (storage-custody.ts): api-edge does not forward /v1/internal/…, so only a
// service binding reaches them. Keys are encrypted with the same custody key,
// each kind in its own table, so no caller can mint a key of another kind.

interface Kind {
  table: "integrations_ai_grants" | "integrations_import_grants";
  prefix: "iai" | "iim";
}
const KINDS: Record<string, Kind> = {
  "ai-credentials": { table: "integrations_ai_grants", prefix: "iai" },
  "import-credentials": { table: "integrations_import_grants", prefix: "iim" },
};
const ORG_RE = /^org_[0-9a-f]{32}$/;
const PROVIDER_RE = /^[a-z0-9-]{1,40}$/;
const FIELD_RE = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const MAX_FIELDS = 8;
const MAX_VALUE = 4096;

function ready(env: Env, requestId: string): Response | null {
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  if (!env.STORAGE_CREDENTIALS_KEY) return errorResponse("internal_error", "Credential custody is not configured", 503, requestId);
  return null;
}

/** The secrets as a flat map of short strings, or null. A key never holds a line break, which would split a header. */
function secretsOf(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > MAX_FIELDS) return null;
  const ok = entries.every(([k, x]) => FIELD_RE.test(k) && typeof x === "string" && x.length > 0 && x.length <= MAX_VALUE && /^[\x20-\x7e]+$/.test(x));
  return ok ? (Object.fromEntries(entries) as Record<string, string>) : null;
}

const PATH_RE = /^\/v1\/internal\/(ai-credentials|import-credentials)(?:\/([a-z]{3}_[0-9a-f]{32})\/(mint|revoke))?$/;

/** Answers a custody route for a model's or an import's key; null when the path is not one. */
export async function handleAiCustody(pathname: string, request: Request, env: Env, requestId: string): Promise<Response | null> {
  const path = PATH_RE.exec(pathname);
  if (!path) return null;
  const kind = KINDS[path[1]!]!;
  const ref = path[2];
  if (ref && !ref.startsWith(`${kind.prefix}_`)) return errorResponse("not_found", "No such credential", 404, requestId);
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (request.headers.get("x-internal-caller") !== "photos-worker") return errorResponse("not_found", "Not found", 404, requestId);
  const notReady = ready(env, requestId);
  if (notReady) return notReady;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (typeof body?.orgId !== "string" || !ORG_RE.test(body.orgId)) return errorResponse("validation_failed", "orgId is required", 400, requestId);
  if (!ref) return store(env, kind, body.orgId, body, requestId);
  return path[3] === "mint" ? mint(env, kind, ref, body.orgId, requestId) : revoke(env, kind, ref, body.orgId, requestId);
}

/** POST /v1/internal/…-credentials {orgId, actorId, provider, secrets} */
async function store(env: Env, kind: Kind, orgId: string, body: Record<string, unknown>, requestId: string): Promise<Response> {
  const secrets = secretsOf(body.secrets);
  if (typeof body.actorId !== "string" || !PROVIDER_RE.test(String(body.provider)) || !secrets) {
    return errorResponse("validation_failed", "actorId, provider and secrets are required", 400, requestId);
  }
  const enc = await createEncryptionAdapter(env.STORAGE_CREDENTIALS_KEY);
  if (!enc) return errorResponse("internal_error", "Credential custody is not configured", 503, requestId);
  const ref = `${kind.prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
  await env.PLATFORM_DB!.prepare(`INSERT INTO ${kind.table} (id, org_id, provider, envelope, created_by) VALUES (?, ?, ?, ?, ?)`)
    .bind(ref, orgId, String(body.provider), JSON.stringify(await enc.encrypt(JSON.stringify(secrets))), body.actorId)
    .run();
  return successResponse({ ref }, requestId, 201);
}

/** POST …/{ref}/mint {orgId}: the secrets, for one run. */
async function mint(env: Env, kind: Kind, ref: string, orgId: string, requestId: string): Promise<Response> {
  const row = await env.PLATFORM_DB!.prepare(`SELECT provider, envelope FROM ${kind.table} WHERE id = ? AND org_id = ? AND status = 'active'`).bind(ref, orgId).first<{ provider: string; envelope: string }>();
  if (!row) return errorResponse("not_found", "No such credential", 404, requestId);
  const enc = await createEncryptionAdapter(env.STORAGE_CREDENTIALS_KEY);
  if (!enc) return errorResponse("internal_error", "Credential custody is not configured", 503, requestId);
  const secrets = JSON.parse(await enc.decrypt(JSON.parse(row.envelope) as CiphertextEnvelope)) as Record<string, string>;
  return successResponse({ provider: row.provider, secrets }, requestId);
}

/** POST …/{ref}/revoke {orgId}: the key is erased, not only marked. */
async function revoke(env: Env, kind: Kind, ref: string, orgId: string, requestId: string): Promise<Response> {
  const r = await env.PLATFORM_DB!.prepare(
    `UPDATE ${kind.table} SET status = 'revoked', envelope = '{}', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND org_id = ? AND status = 'active'`,
  )
    .bind(ref, orgId)
    .run();
  return (r.meta.changes ?? 0) > 0 ? successResponse({ ref, status: "revoked" }, requestId) : errorResponse("not_found", "No such credential", 404, requestId);
}

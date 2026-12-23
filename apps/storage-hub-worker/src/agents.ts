import type { AgentAbilities, AgentPaired, AgentPairing, HomeAgent } from "@saas/contracts/agents";
import { contextForTenant, controlScope, newId, takeAgentCode, type TenantContext } from "@saas/photos-db";
import { agentLink, toSession } from "./agent-link.js";
import type { AgentStatus } from "./agent-session.js";
import { audit } from "./alerts.js";
import { tenant, type Actor } from "./connections.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";

// Home agents (home-agent design §2, PXG-2). A person's routes:
//
//   GET    …/storage/agents
//   POST   …/storage/agents:pair      {name}: a code, good once, for ten minutes
//   PATCH  …/storage/agents/{agt}     {name}
//   DELETE …/storage/agents/{agt}     revokes it, at once and for good
//
// The agent's own, which carry its token and no person:
//
//   POST   /v1/agents:pair            {code, version, system} → its token, this once
//   GET    /v1/agents/channel         WebSocket
//   GET, PUT /v1/agents/streams/{id}  the bytes that go with a piece of work
//   DELETE /v1/agents/self            its user took it off the machine
//   GET    /v1/agents/check           whose token this is: api-edge asks, and lets nobody else
//
// A token is `pra_<the agent's ULID>_<43 characters>`. Only its SHA-256 is kept.

export const AGENTS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/agents(?:(:pair)|\/(agt_[0-9A-HJKMNP-TV-Z]{26}))?$/;
export const AGENT_SIDE_RE = /^\/v1\/agents(?::(pair)|\/(channel|self|check|streams\/[0-9a-f-]{36}))$/;
const TOKEN_RE = /^Bearer (pra_([0-9A-HJKMNP-TV-Z]{26})_[A-Za-z0-9_-]{43})$/;

const CODE_MS = 10 * 60_000;
const MAX_CODES = 5;
export const MAX_AGENTS = 20;
/** Without the letters people mistake for others. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

interface AgentRow {
  id: string;
  name: string;
  state: "active" | "revoked";
  version: string | null;
  system: string | null;
  abilities: string;
  last_seen_at: number | null;
  created_at: number;
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Ten characters, fifty bits: more than can be tried in ten minutes at any rate the edge lets through. */
function newCode(): string {
  const c = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => ALPHABET[b & 31]).join("");
  return `${c.slice(0, 5)}-${c.slice(5)}`;
}

/** As it was typed in: any case, any spacing, and O for 0. */
export const plainCode = (s: string): string => s.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

const nameOf = (v: unknown): string | null => {
  const n = typeof v === "string" ? v.replace(/\p{C}/gu, "").trim().slice(0, 60) : "";
  return n || null;
};

function toWire(r: AgentRow, live: AgentStatus | null): HomeAgent {
  const said = live?.hello ?? (JSON.parse(r.abilities) as Partial<AgentAbilities>);
  const seen = Math.max(live?.lastSeenAt ?? 0, r.last_seen_at ?? 0);
  return {
    id: r.id,
    name: r.name,
    online: live?.online ?? false,
    version: live?.hello?.version ?? r.version,
    system: live?.hello?.system ?? r.system,
    folders: said.folders ?? [],
    ml: said.ml ?? false,
    transcode: said.transcode ?? false,
    lastSeenAt: seen ? new Date(seen).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

const subject = (r: Pick<AgentRow, "id" | "name">) => ({ id: r.id, label: r.name, kind: "home_agent" });

/** A tenant's agent that is not revoked. */
export function agentOf(env: Env, ctx: TenantContext, agentId: string): Promise<AgentRow | null> {
  return controlScope(env, ctx).first<AgentRow>("home_agent", { id: agentId, state: "active" });
}

async function revoke(env: Env, ctx: TenantContext, r: AgentRow, by: { actor?: Actor; requestId: string }): Promise<void> {
  // The channel first: whatever happens after this, the agent can do nothing more.
  await agentLink(env.AGENT_SESSION!, r.id).revoke();
  const n = await controlScope(env, ctx).update("home_agent", { id: r.id, state: "active" }, { state: "revoked", updated_at: Date.now() });
  if (n) await audit(env, ctx, "storage.agent.revoked", subject(r), by.actor ? `Home agent "${r.name}" revoked` : `Home agent "${r.name}" removed itself`, by);
}

export async function handleAgents(request: Request, env: Env, m: RegExpExecArray, actor: Actor, requestId: string): Promise<Response> {
  const [, org, pair, agentId] = m as unknown as [string, string, string | undefined, string | undefined];
  if (!env.AGENT_SESSION) return errorResponse("internal_error", "Agents are not available", 503, requestId);
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(env, ctx);
  const allowed = pair ? ["POST"] : agentId ? ["PATCH", "DELETE"] : ["GET"];
  if (!allowed.includes(request.method)) return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const live = (r: AgentRow) => agentLink(env.AGENT_SESSION!, r.id).status().catch(() => null);

  if (request.method === "GET") {
    const rows = await scope.select<AgentRow>("home_agent", { state: "active" }, { orderBy: [["created_at", "asc"]] });
    return successResponse(await Promise.all(rows.map(async (r) => toWire(r, await live(r)))), requestId);
  }

  const body = request.method === "DELETE" ? {} : (((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>);
  const name = nameOf(body.name);
  if (request.method !== "DELETE" && !name) return errorResponse("validation_failed", "name: what to call this computer", 400, requestId);
  const now = Date.now();

  if (pair) {
    if ((await scope.count("home_agent", { state: "active" })) >= MAX_AGENTS) return errorResponse("agent_limit_reached", `A workspace has at most ${MAX_AGENTS} agents`, 409, requestId);
    await scope.delete("home_agent_code", { expires_at: { lte: now } });
    if ((await scope.count("home_agent_code")) >= MAX_CODES) return errorResponse("rate_limited", "There are unused codes already; wait until they run out", 429, requestId);
    const code = newCode();
    await scope.insert("home_agent_code", { code_hash: await sha256Hex(plainCode(code)), name, created_by: actor.id, expires_at: now + CODE_MS, created_at: now });
    const res = successResponse({ code, name: name!, expiresAt: new Date(now + CODE_MS).toISOString() } satisfies AgentPairing, requestId, 201);
    // Not to be kept for a repeated request either (api-edge, idempotency.ts).
    res.headers.set("cache-control", "no-store");
    return res;
  }

  const row = await agentOf(env, ctx, agentId!);
  if (!row) return errorResponse("not_found", "No such agent", 404, requestId);
  if (request.method === "DELETE") {
    await revoke(env, ctx, row, { actor, requestId });
    return successResponse({ id: row.id, revoked: true }, requestId);
  }
  await scope.update("home_agent", { id: row.id }, { name, updated_at: now });
  return successResponse(toWire({ ...row, name: name! }, await live(row)), requestId);
}

async function pairAgent(request: Request, env: Env, requestId: string): Promise<Response> {
  const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const code = typeof b.code === "string" ? plainCode(b.code.slice(0, 40)) : "";
  const now = Date.now();
  const taken = code.length === 10 ? await takeAgentCode(env, await sha256Hex(code), now) : null;
  const ctx = taken && (await contextForTenant(env, taken.tenantId, taken.createdBy));
  // One answer for a wrong code, a used one and an old one.
  if (!taken || !ctx) return errorResponse("pairing_code_invalid", "This code does not work. Ask for a new one in PixelRoll, under Settings, Storage, Agents", 400, requestId);
  const scope = controlScope(env, ctx);
  if ((await scope.count("home_agent", { state: "active" })) >= MAX_AGENTS) return errorResponse("agent_limit_reached", `A workspace has at most ${MAX_AGENTS} agents`, 409, requestId);
  const id = newId("agt", now);
  const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const token = `pra_${id.slice(4)}_${secret}`;
  const word = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : null);
  await scope.insert("home_agent", {
    id, name: taken.name, token_hash: await sha256Hex(token), version: word(b.version, /^[\w.+-]{1,40}$/), system: word(b.system, /^[a-z0-9-]{1,40}$/),
    created_by: taken.createdBy, created_at: now, updated_at: now,
  });
  await audit(env, ctx, "storage.agent.paired", subject({ id, name: taken.name }), `Home agent "${taken.name}" paired`, { actor: { type: "user", id: taken.createdBy }, requestId });
  const res = successResponse({ agentId: id, name: taken.name, token } satisfies AgentPaired, requestId, 201);
  res.headers.set("cache-control", "no-store");
  return res;
}

/** A request the agent made itself. */
export async function handleAgentSide(request: Request, env: Env, m: RegExpExecArray, requestId: string): Promise<Response> {
  if (!env.AGENT_SESSION) return errorResponse("internal_error", "Agents are not available", 503, requestId);
  if (m[1]) return request.method === "POST" ? pairAgent(request, env, requestId) : errorResponse("unsupported", "Method not allowed", 405, requestId);
  const t = TOKEN_RE.exec(request.headers.get("authorization") ?? "");
  if (!t) return errorResponse("unauthenticated", "This agent is not known here", 401, requestId);
  const agentId = `agt_${t[2]!}`;
  const hash = await sha256Hex(t[1]!);
  if (m[2] !== "self") return toSession(env.AGENT_SESSION, agentId, hash, `/${m[2]!}`, request);

  if (request.method !== "DELETE") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const checked = await toSession(env.AGENT_SESSION, agentId, hash, "/check", new Request(request.url));
  if (!checked.ok) return checked;
  const { tenantId } = ((await checked.json()) as { data: { tenantId: string } }).data;
  const ctx = await contextForTenant(env, tenantId, "internal:agent");
  const row = ctx && (await agentOf(env, ctx, agentId));
  if (ctx && row) await revoke(env, ctx, row, { requestId });
  return successResponse({ id: agentId, revoked: true }, requestId);
}

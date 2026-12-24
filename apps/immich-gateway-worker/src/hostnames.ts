import { controlScope, freeImmichHostname, type ControlScope, type TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { audit } from "./events.js";
import { errorResponse, successResponse } from "./http.js";
import { openServer, type Asker } from "./servers.js";

// A server at a hostname its owner has (PXK-3), through Cloudflare for SaaS:
//   GET|PUT|DELETE /v1/organizations/{org}/immich-servers/{ims}/custom-hostname   {hostname}
//
// Off until the zone, its token and the CNAME target are configured (env.ts):
// then nothing here calls Cloudflare. A hostname is served only once Cloudflare
// says both that it is proven to be its owner's and that its certificate is out.

export const CUSTOM_HOSTNAME_RE = /^\/v1\/organizations\/([^/]+)\/immich-servers\/(ims_[0-9A-HJKMNP-TV-Z]{26})\/custom-hostname$/;
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME_RE = new RegExp(`^(?:${LABEL}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$`);
/** Names that mean something inside, or that nobody can own. api-edge's calls are known by an `.internal` one. */
const NOBODYS = ["internal", "local", "localhost", "invalid", "test", "example", "onion", "arpa", "workers.dev", "pages.dev"];
/** How long someone may hold a name without proving it is theirs. */
const PROVE_MS = 7 * 86_400_000;
const RECHECK_MS = 60 * 60_000;

interface Row {
  server_id: string;
  hostname: string;
  provider_id: string | null;
  state: "pending" | "active";
  record: string | null;
  problem: string | null;
  created_at: number;
  checked_at: number;
}

export interface HostnameWire {
  hostname: string;
  state: "pending" | "active";
  /** What to add at the hostname's DNS provider. */
  records: { type: "CNAME" | "TXT"; name: string; value: string }[];
  /** What Cloudflare is waiting for, while it is pending. */
  problem: string | null;
}

interface Config {
  zone: string;
  token: string;
  target: string;
}

export function hostnamesConfig(env: Env): Config | null {
  const [zone, token, target] = [env.IMMICH_HOSTNAMES_ZONE_ID, env.IMMICH_HOSTNAMES_TOKEN, env.IMMICH_HOSTNAMES_TARGET];
  return zone && token && target ? { zone, token, target: target.toLowerCase() } : null;
}

const under = (name: string, domain: string) => name === domain || name.endsWith(`.${domain}`);

/** A hostname someone could have, in the form it is kept; null for any other text. */
export function hostnameOf(env: Env, v: unknown): string | null {
  if (typeof v !== "string") return null;
  const name = v.trim().toLowerCase().replace(/\.$/, "");
  if (name.length > 253 || !HOSTNAME_RE.test(name)) return null;
  const target = env.IMMICH_HOSTNAMES_TARGET?.toLowerCase() ?? "";
  // Ours: a name in the zone would shadow another server, or this product.
  const ours = [env.SERVERS_DOMAIN?.toLowerCase(), target, target.split(".").slice(1).join(".")].filter((d): d is string => Boolean(d?.includes(".")));
  return [...NOBODYS, ...ours].some((d) => under(name, d)) ? null : name;
}

interface CloudflareHostname {
  id: string;
  status?: string;
  ssl?: { status?: string; validation_errors?: { message?: string }[] };
  ownership_verification?: { type?: string; name?: string; value?: string };
  verification_errors?: string[];
}

class CloudflareError extends Error {
  constructor(readonly status: number) {
    super(`cloudflare answered ${status}`);
  }
}

async function cloudflare(cfg: Config, method: string, path = "", body?: unknown): Promise<CloudflareHostname | null> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${cfg.zone}/custom_hostnames${path}`, {
    method,
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(15_000),
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).catch(() => {
    throw new CloudflareError(0);
  });
  const b = (await res.json().catch(() => null)) as { success?: boolean; result?: CloudflareHostname } | null;
  if (!res.ok) throw new CloudflareError(res.status);
  return b?.result ?? null;
}

/** Gives a hostname back; one that is gone already is as good. */
async function giveBack(cfg: Config, providerId: string | null): Promise<boolean> {
  if (!providerId) return true;
  try {
    await cloudflare(cfg, "DELETE", `/${encodeURIComponent(providerId)}`);
    return true;
  } catch (err) {
    return err instanceof CloudflareError && err.status === 404;
  }
}

/** What Cloudflare says, as columns. */
function readState(h: CloudflareHostname, now: number): Pick<Row, "provider_id" | "state" | "record" | "problem" | "checked_at"> {
  const active = h.status === "active" && h.ssl?.status === "active";
  const own = h.ownership_verification;
  return {
    provider_id: h.id,
    state: active ? "active" : "pending",
    record: own?.type === "txt" && own.name && own.value ? JSON.stringify({ name: own.name, value: own.value }) : null,
    problem: active ? null : (h.verification_errors?.[0] ?? h.ssl?.validation_errors?.[0]?.message ?? null)?.slice(0, 300) ?? null,
    checked_at: now,
  };
}

function wire(cfg: Config | null, r: Row): HostnameWire {
  const own = r.record ? (JSON.parse(r.record) as { name: string; value: string }) : null;
  return {
    hostname: r.hostname,
    state: r.state,
    records: [...(cfg ? [{ type: "CNAME" as const, name: r.hostname, value: cfg.target }] : []), ...(own && r.state === "pending" ? [{ type: "TXT" as const, ...own }] : [])],
    problem: r.problem,
  };
}

const rowOf = (c: ControlScope, serverId: string) => c.first<Row>("immich_hostname", { server_id: serverId });

/** The server's own hostname as last known, for its page and its address. */
export async function hostnameFor(env: Env, c: ControlScope, serverId: string): Promise<HostnameWire | null> {
  const row = await rowOf(c, serverId);
  return row && wire(hostnamesConfig(env), row);
}

/** Before a server is deleted. A hostname Cloudflare does not give back now is freed when someone next asks for it. */
export async function dropHostname(env: Env, ctx: TenantContext, serverId: string): Promise<void> {
  const c = controlScope(env, ctx);
  const [cfg, row] = [hostnamesConfig(env), await rowOf(c, serverId)];
  if (row && (!row.provider_id || (cfg && (await giveBack(cfg, row.provider_id))))) await c.delete("immich_hostname", { server_id: serverId });
}

/** Gives back every hostname of a workspace that ends. False: one is still held, so ask again. */
export async function dropHostnames(env: Env, ctx: TenantContext): Promise<boolean> {
  const c = controlScope(env, ctx);
  for (const r of await c.select<{ server_id: string }>("immich_hostname", {}, { columns: ["server_id"] })) await dropHostname(env, ctx, r.server_id);
  return (await c.count("immich_hostname")) === 0;
}

export async function handleCustomHostname(request: Request, env: Env, org: string, serverId: string, asker: Asker, requestId: string): Promise<Response> {
  const o = await openServer(env, org, serverId, asker, requestId);
  if (o instanceof Response) return o;
  if (!asker.manager) return errorResponse("forbidden", "Only an owner or admin of the workspace can change its Immich servers", 403, requestId);
  const { ctx, c, row: server } = o;
  const cfg = hostnamesConfig(env);
  if (!["GET", "PUT", "DELETE"].includes(request.method)) return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const had = await rowOf(c, serverId);
  if (request.method === "GET" && !had) return successResponse(null, requestId);
  if (!cfg) return request.method === "GET" ? successResponse(wire(null, had!), requestId) : errorResponse("feature_off", "Custom domains are not turned on here", 409, requestId);
  const unavailable = () => errorResponse("provider_unavailable", "Cloudflare did not take that right now. Try again in a moment.", 502, requestId);
  const now = Date.now();

  if (request.method === "GET") {
    if (had!.state === "active" && now - had!.checked_at < RECHECK_MS) return successResponse(wire(cfg, had!), requestId);
    try {
      const h = await cloudflare(cfg, "GET", `/${encodeURIComponent(had!.provider_id ?? "")}`);
      if (h?.id) await c.update("immich_hostname", { server_id: serverId }, readState(h, now));
    } catch (err) {
      // Cloudflare drops a name that points elsewhere for a week: it is no longer proven.
      if (err instanceof CloudflareError && err.status === 404) await c.update("immich_hostname", { server_id: serverId }, { state: "pending", problem: "Cloudflare no longer has this hostname. Remove it and add it again.", checked_at: now });
    }
    return successResponse(wire(cfg, (await rowOf(c, serverId))!), requestId);
  }

  if (request.method === "DELETE") {
    if (!had) return errorResponse("not_found", "This server has no custom domain", 404, requestId);
    if (!(await giveBack(cfg, had.provider_id))) return unavailable();
    await c.delete("immich_hostname", { server_id: serverId });
    await audit(env, ctx, "immich.server.updated", server, `Took ${had.hostname} off the Immich server “${server.name}”`, { actorId: asker.id, requestId, payload: { changed: ["customHostname"], hostname: null } });
    return successResponse({ hostname: had.hostname, removed: true }, requestId);
  }

  const b = (await request.json().catch(() => null)) as { hostname?: unknown } | null;
  const hostname = hostnameOf(env, b?.hostname);
  if (!hostname) return errorResponse("validation_failed", "hostname: a name you have, such as photos.your-domain.com", 400, requestId);
  if (had?.hostname === hostname) return successResponse(wire(cfg, had), requestId);
  if (had) return errorResponse("conflict", `This server is at ${had.hostname}; remove that first`, 409, requestId);
  const freed = await freeImmichHostname(env, hostname, now - PROVE_MS);
  if (freed && !(await giveBack(cfg, freed.providerId))) return unavailable();
  try {
    // Ours first, so that two asking at once are one answer.
    await c.insert("immich_hostname", { server_id: serverId, hostname, created_at: now, checked_at: now });
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) return errorResponse("hostname_taken", `${hostname} is taken`, 409, requestId);
    throw err;
  }
  try {
    const h = await cloudflare(cfg, "POST", "", { hostname, ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } });
    if (!h?.id) throw new CloudflareError(502);
    await c.update("immich_hostname", { server_id: serverId }, readState(h, now));
  } catch (err) {
    await c.delete("immich_hostname", { server_id: serverId });
    if (err instanceof CloudflareError && err.status === 409) return errorResponse("hostname_taken", `${hostname} is taken`, 409, requestId);
    return unavailable();
  }
  await audit(env, ctx, "immich.server.updated", server, `Put the Immich server “${server.name}” at ${hostname}`, { actorId: asker.id, requestId, payload: { changed: ["customHostname"], hostname } });
  return successResponse(wire(cfg, (await rowOf(c, serverId))!), requestId, 201);
}

import { requireMember } from "./access.js";
import type { Env } from "./env.js";
import { memberEnded, workspaceEnded } from "./member-ended.js";
import { errorResponse, requestIdOf, successResponse } from "./http.js";
import { handleServer, handleServers, handleSessions, SERVER_RE, SERVERS_RE, SESSIONS_RE, type Asker } from "./servers.js";
import { CUSTOM_HOSTNAME_RE, handleCustomHostname } from "./hostnames.js";
import { handleHost, handleSurface, SURFACE_RE } from "./immich/surface.js";
import "./immich/groups.js";
import "./immich/assets.js";
import "./immich/resumable.js";
import "./immich/sync.js";
import "./immich/keys.js";
import "./immich/users.js";
import "./immich/people.js";
import "./immich/albums.js";
import "./immich/sharing.js";
import "./immich/links.js";
import "./immich/tags.js";
import "./immich/stacks.js";
import "./immich/memories.js";
import "./immich/search.js";
import "./immich/timeline.js";
import "./immich/library.js";
import "./immich/jobs.js";
import { SHARE_PAGE_RE } from "./immich/share-page.js";
import "./immich/sessions.js";
import { API_KEYS_RE, APP_PASSWORDS_RE, handleApiKeys, handleAppPasswords, handleOAuthCode, OAUTH_CODES_RE } from "./app-auth.js";

/**
 * The hostname api-edge (photos-facade.ts) and membership-worker use on their service bindings. This
 * Worker also has a public address, where anyone can send any header, so the
 * `x-actor-*` headers count only on a request that came over the binding. A
 * public request cannot carry this hostname: Cloudflare routes by it, and no
 * server can be given it (`hostnameOf` in hostnames.ts).
 */
const EDGE_HOSTNAME = "immich-gateway.internal";

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = requestIdOf(request);

  if (url.pathname === "/health") {
    return successResponse({ service: "immich-gateway-worker", environment: env.ENVIRONMENT }, requestId);
  }

  // The Immich surface: public, on each virtual server's address.
  const surface = SURFACE_RE.exec(url.pathname);
  // `/s/<slug>` alone is a shared link on a server at a hostname of its own.
  if (surface?.[2]) return handleSurface(request, env, surface[1]!, surface[2] ?? "");

  // Platform routes: only through api-edge, which sets the actor.
  if (url.hostname !== EDGE_HOSTNAME) {
    // A server at a hostname of its own.
    if (url.pathname.startsWith("/api/") || SHARE_PAGE_RE.test(url.pathname) || url.pathname === "/.well-known/immich") return handleHost(request, env, url);
    return errorResponse("not_found", `Route not found: ${url.pathname}`, 404, requestId);
  }
  // From membership-worker and identity-worker, over their bindings: nobody is acting here.
  if (url.pathname.startsWith("/v1/internal/")) {
    return (await memberEnded(request, env, url.pathname, requestId)) ?? (await workspaceEnded(request, env, url.pathname, requestId)) ?? errorResponse("not_found", `Route not found: ${url.pathname}`, 404, requestId);
  }
  const actorId = request.headers.get("x-actor-subject-id");
  if (!actorId) return errorResponse("unauthenticated", "Missing actor", 401, requestId);
  const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
  const email = request.headers.get("x-actor-email") ?? "";

  const routes: [RegExp, (m: RegExpExecArray, asker: Asker) => Promise<Response>][] = [
    [SERVERS_RE, (m, asker) => handleServers(request, env, m[1]!, asker, requestId)],
    [SERVER_RE, (m, asker) => handleServer(request, env, m[1]!, m[2]!, m[3], asker, requestId)],
    [SESSIONS_RE, (m, asker) => handleSessions(request, env, m[1]!, m[2]!, m[3], asker, requestId)],
    [APP_PASSWORDS_RE, (m, asker) => handleAppPasswords(request, env, m[1]!, m[2]!, m[3], { ...asker, email }, requestId)],
    [CUSTOM_HOSTNAME_RE, (m, asker) => handleCustomHostname(request, env, m[1]!, m[2]!, asker, requestId)],
    [API_KEYS_RE, (m, asker) => handleApiKeys(request, env, m[1]!, m[2]!, m[3], { ...asker, email }, requestId)],
    [OAUTH_CODES_RE, (m, asker) => handleOAuthCode(request, env, m[1]!, m[2]!, { ...asker, email }, requestId)],
  ];
  for (const [ROUTE_RE, handler] of routes) {
    const m = ROUTE_RE.exec(url.pathname);
    if (!m) continue;
    const standing = await requireMember(env.MEMBERSHIP_WORKER, actor, m[1]!, requestId);
    if (standing instanceof Response) return standing;
    return handler(m, { ...actor, manager: standing === "manager" });
  }
  return errorResponse("not_found", `Route not found: ${url.pathname}`, 404, requestId);
}

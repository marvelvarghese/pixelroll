import { immichServerBySlug, type ImmichServerRow, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { immichError, immichJson } from "./http.js";

// The Immich-compatible surface (immich-server design §2), on a virtual
// server's address: `/s/<slug>/api/…` until the product has a domain, then
// `<slug>.<domain>/api/…`. Each request resolves the server, refuses a paused
// one with Immich's 503, then (PX-19, PX-20) authenticates and translates onto
// the native photos API over service bindings.

export const SURFACE_RE = /^\/s\/([a-z0-9][a-z0-9-]{2,39})(\/.*)?$/;

export interface ServerRequest {
  request: Request;
  env: Env;
  server: ImmichServerRow;
  ctx: TenantContext;
  /** The Immich path after `/api`, e.g. `/server/ping`. */
  path: string;
  url: URL;
}

/** Handlers by `METHOD /path`, filled by the group modules. */
export type Handler = (r: ServerRequest) => Promise<Response> | Response;
export const ROUTES = new Map<string, Handler>();

export function on(method: string, path: string, h: Handler): void {
  ROUTES.set(`${method} ${path}`, h);
}

/** Routes with ids in the path (`/assets/{id}/…`), tried in order after exact ones. */
export const PATTERNS: { method: string; match: (path: string) => boolean; handler: Handler }[] = [];
export function onMatch(method: string, match: (path: string) => boolean, handler: Handler): void {
  PATTERNS.push({ method, match, handler });
}

// The `server` group's liveness probe: the app calls it to check an address.
on("GET", "/server/ping", () => immichJson({ res: "pong" }));

export async function handleSurface(request: Request, env: Env, slug: string, rest: string): Promise<Response> {
  const url = new URL(request.url);
  if (rest === "/.well-known/immich") return immichError(404, "Not found");
  if (!rest.startsWith("/api/") && rest !== "/api") return immichError(404, "Not found");
  const found = await immichServerBySlug(env, slug, "immich:anonymous");
  if (!found) return immichError(404, "No such server");
  if (found.server.state === "paused") return immichError(503, "This server is paused. Ask its owner to resume it.", { "retry-after": "3600" });
  const path = rest.slice(4) || "/";
  const handler = ROUTES.get(`${request.method} ${path}`) ?? PATTERNS.find((p) => p.method === request.method && p.match(path))?.handler;
  if (!handler) return immichError(404, `Cannot ${request.method} /api${path}`);
  return handler({ request, env, server: found.server, ctx: found.ctx, path, url });
}

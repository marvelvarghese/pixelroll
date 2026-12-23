import { IMMICH_OPERATIONS, type ImmichOperation } from "@saas/contracts/immich-operations";
import { immichServerByHostname, immichServerBySlug, type ImmichServerRow, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { ImmichError, immichError } from "./http.js";
import { nativeFailure, NativeError } from "./native.js";

// The Immich-compatible surface (immich-server design §2), on a virtual
// server's address: `/s/<slug>/api/…` until the product has a domain, then
// `<slug>.<domain>/api/…`. Each request finds the server, refuses a paused
// one, then its operation in the pinned API, whose handler signs the person in
// (`signedIn`) and translates onto the native photos API.

export const SURFACE_RE = /^\/s\/([a-z0-9][a-z0-9-]{2,39})(\/.*)?$/;

export interface ServerRequest {
  request: Request;
  env: Env;
  server: ImmichServerRow;
  ctx: TenantContext;
  /** The Immich path after `/api`, e.g. `/server/ping`. */
  path: string;
  /** What the path's `{…}` parts are. */
  params: Record<string, string>;
  /** What the pinned API says of this operation: its permission and status. */
  op: ImmichOperation;
  url: URL;
}

/** Answers a Response, or what becomes the JSON body with the operation's own status; nothing for an empty one. */
export type Handler = (r: ServerRequest) => unknown;

interface Route {
  op: ImmichOperation;
  handler: Handler;
}

const exact = new Map<string, Route>();
const withParams: { method: string; parts: string[]; route: Route }[] = [];

/** Serves an operation of the pinned API, named as its spec names it: `GET`, `/albums/{id}`. */
export function on(method: string, path: string, handler: Handler): void {
  const op = IMMICH_OPERATIONS[`${method} ${path}`];
  if (!op) throw new Error(`the pinned Immich API has no ${method} ${path}`);
  const route = { op, handler };
  if (path.includes("{")) withParams.push({ method, parts: path.split("/"), route });
  else exact.set(`${method} ${path}`, route);
}

/** Routes that tell for themselves whether a path is theirs; tried last. */
const matched: { method: string; match: (path: string) => boolean; route: Route }[] = [];
export function onMatch(method: string, match: (path: string) => boolean, handler: Handler): void {
  matched.push({ method, match, route: { op: { status: 200 } as ImmichOperation, handler } });
}

/** What is served, by `METHOD /path/{id}`: the conformance report and the tests read it. */
export const served = (): string[] => [...exact.keys(), ...withParams.map((r) => `${r.method} ${r.parts.join("/")}`)].sort();

function find(method: string, path: string): { route: Route; params: Record<string, string> } | null {
  const one = exact.get(`${method} ${path}`);
  if (one) return { route: one, params: {} };
  const given = path.split("/");
  for (const r of withParams) {
    if (r.method !== method || r.parts.length !== given.length) continue;
    const params: Record<string, string> = {};
    const same = r.parts.every((part, i) => {
      if (!part.startsWith("{")) return part === given[i];
      params[part.slice(1, -1)] = given[i]!;
      return given[i] !== "";
    });
    if (same) return { route: r.route, params };
  }
  const own = matched.find((m) => m.method === method && m.match(path));
  if (own) return { route: own.route, params: {} };
  // The pinned API does not list a HEAD, which is a GET without its body.
  if (method === "HEAD") return find("GET", path);
  // Clients of the major before send PUT where this one has PATCH; Immich takes both.
  return method === "PUT" ? find("PATCH", path) : null;
}

// The liveness probe: the app calls it to check an address.
on("GET", "/server/ping", () => ({ res: "pong" }));

type Found = Awaited<ReturnType<typeof immichServerBySlug>>;

export async function handleSurface(request: Request, env: Env, slug: string, rest: string): Promise<Response> {
  if (!rest.startsWith("/api/")) return immichError(404, "Not found");
  return serve(request, env, await immichServerBySlug(env, slug, "immich:anonymous"), rest.slice(4));
}

/** The same, for a server at a hostname of its own: `<slug>.<domain>`, or its owner's. */
export async function handleHost(request: Request, env: Env, url: URL): Promise<Response> {
  const host = url.hostname.toLowerCase();
  const domain = env.SERVERS_DOMAIN && `.${env.SERVERS_DOMAIN.toLowerCase()}`;
  const found = domain && host.endsWith(domain) ? await immichServerBySlug(env, host.slice(0, -domain.length), "immich:anonymous") : await immichServerByHostname(env, host, "immich:anonymous");
  if (url.pathname === "/.well-known/immich") return found && request.method === "GET" ? Response.json({ api: { endpoint: "/api" } }) : immichError(404, "Not found");
  return serve(request, env, found, url.pathname.slice(4));
}

async function serve(request: Request, env: Env, found: Found, path: string): Promise<Response> {
  const url = new URL(request.url);
  if (!found) return immichError(404, "No such server");
  if (found.server.state === "paused") return immichError(503, "This server is paused. Ask its owner to resume it.", { "retry-after": "3600" });
  const hit = find(request.method, path);
  if (!hit) return immichError(404, `Cannot ${request.method} /api${path}`);
  const { op, handler } = hit.route;
  try {
    const out = await handler({ request, env, server: found.server, ctx: found.ctx, path, params: hit.params, op, url });
    if (out instanceof Response) return out;
    return out === undefined ? new Response(null, { status: op.status === 200 ? 204 : op.status }) : Response.json(out, { status: op.status });
  } catch (err) {
    if (err instanceof ImmichError) return immichError(err.status, err.message, err.headers);
    if (err instanceof NativeError) return nativeFailure(err);
    throw err;
  }
}

import { IMMICH_OPERATIONS, type ImmichOperation } from "@saas/contracts/immich-operations";
import { immichServerByHostname, immichServerBySlug, type ImmichServerRow, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { ImmichError, immichError } from "./http.js";
import { SHARE_PAGE_RE, sharePage } from "./share-page.js";
import { nativeFailure, NativeError } from "./native.js";
import { askForVersion } from "./versions.js";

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
  /** `GET /albums/{id}` */
  name: string;
}

const exact = new Map<string, Route>();
const withParams: { method: string; parts: string[]; route: Route }[] = [];

/** Serves an operation of the pinned API, named as its spec names it: `GET`, `/albums/{id}`. */
export function on(method: string, path: string, handler: Handler): void {
  const op = IMMICH_OPERATIONS[`${method} ${path}`];
  if (!op) throw new Error(`the pinned Immich API has no ${method} ${path}`);
  const route = { op, handler, name: `${method} ${path}` };
  if (path.includes("{")) withParams.push({ method, parts: path.split("/"), route });
  else exact.set(`${method} ${path}`, route);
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
  // The pinned API does not list a HEAD, which is a GET without its body.
  if (method === "HEAD") return find("GET", path);
  // Clients of the major before send PUT where this one has PATCH; Immich takes both.
  return method === "PUT" ? find("PATCH", path) : null;
}

// The liveness probe: the app calls it to check an address.
on("GET", "/server/ping", () => ({ res: "pong" }));

type Found = Awaited<ReturnType<typeof immichServerBySlug>>;

/** What comes before `/api` in this request's path: `/s/<slug>`, or nothing at a hostname of the server's own. */
export const baseOf = (r: Pick<ServerRequest, "url" | "path">): string => r.url.pathname.slice(0, r.url.pathname.length - r.path.length - 4);

/** An address of this request's host. The app keeps what it is told, so whoever typed http:// is told https. */
export const addressAt = (env: Env, url: URL, base: string): string => `${env.PUBLIC_GATEWAY_URL?.startsWith("https:") ? url.origin.replace(/^http:/, "https:") : url.origin}${base}`;

export async function handleSurface(request: Request, env: Env, slug: string, rest: string): Promise<Response> {
  const page = SHARE_PAGE_RE.exec(rest);
  const wellKnown = rest === "/.well-known/immich" && request.method === "GET";
  if (!page && !wellKnown && !rest.startsWith("/api/")) return immichError(404, "Not found");
  const found = await immichServerBySlug(env, slug, "immich:anonymous");
  // The app asks this first, and with no answer calls the address as typed,
  // without `/api`. The whole address: Immich's CLI would take a bare `/api`
  // from the host's root.
  if (wellKnown) return found ? Response.json({ api: { endpoint: `${addressAt(env, new URL(request.url), `/s/${slug}`)}/api` } }) : immichError(404, "Not found");
  return page ? sharePage(request, env, found, page) : serve(request, env, found, rest.slice(4));
}

/** The same, for a server at a hostname of its own: `<slug>.<domain>`, or its owner's. */
export async function handleHost(request: Request, env: Env, url: URL): Promise<Response> {
  const host = url.hostname.toLowerCase();
  const domain = env.SERVERS_DOMAIN && `.${env.SERVERS_DOMAIN.toLowerCase()}`;
  const found = domain && host.endsWith(domain) ? await immichServerBySlug(env, host.slice(0, -domain.length), "immich:anonymous") : await immichServerByHostname(env, host, "immich:anonymous");
  if (url.pathname === "/.well-known/immich") return found && request.method === "GET" ? Response.json({ api: { endpoint: "/api" } }) : immichError(404, "Not found");
  const page = SHARE_PAGE_RE.exec(url.pathname);
  if (page) return sharePage(request, env, found, page);
  return serve(request, env, found, url.pathname.slice(4));
}

async function serve(request: Request, env: Env, found: Found, path: string): Promise<Response> {
  const url = new URL(request.url);
  if (!found) return immichError(404, "No such server");
  if (found.server.state === "paused") return immichError(503, "This server is paused. Ask its owner to resume it.", { "retry-after": "3600" });
  // A slash at the end names the same thing.
  const hit = find(request.method, path.replace(/(?<=.)\/$/, ""));
  if (!hit) return immichError(404, `Cannot ${request.method} /api${path}`);
  const { op, handler, name } = hit.route;
  try {
    askForVersion(request, env, name);
    const out = await handler({ request, env, server: found.server, ctx: found.ctx, path, params: hit.params, op, url });
    if (out instanceof Response) return out;
    return out === undefined ? new Response(null, { status: op.status === 200 ? 204 : op.status }) : Response.json(out, { status: op.status });
  } catch (err) {
    if (err instanceof ImmichError) return immichError(err.status, err.message, err.headers);
    if (err instanceof NativeError) return nativeFailure(err);
    throw err;
  }
}

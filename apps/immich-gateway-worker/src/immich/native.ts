import { controlScope, viewerOf, type LibraryRole } from "@saas/photos-db";
import type { AppUser } from "./auth.js";
import type { ServerRequest } from "./surface.js";

// Calls to the native photos API (design §2.3: the gateway never reads the
// index shards itself), as the signed-in app user, in the server's tenant.

export class NativeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`native: ${code} (${status})`);
  }
}

export async function nativeFetch(r: ServerRequest, u: AppUser, path: string, init: RequestInit = {}): Promise<Response> {
  if (!r.env.PHOTOS_WORKER) throw new NativeError(503, "photos_unavailable");
  const headers = new Headers(init.headers);
  headers.set("x-actor-subject-id", u.userId);
  headers.set("x-actor-subject-type", "user");
  headers.set("x-actor-email", u.email);
  // Only this server's libraries, whatever else the person has (photos-worker's `scoped`).
  headers.set("x-photos-libraries", (await librariesOn(r)).join(","));
  headers.set("x-request-id", `ims_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`);
  return r.env.PHOTOS_WORKER.fetch(`https://photos.internal/v1/organizations/${r.ctx.orgId}${path}`, { ...init, headers });
}

/** The libraries on the server, the one uploads go to first; read once in a request. */
const known = new WeakMap<ServerRequest, Promise<string[]>>();
export function librariesOn(r: ServerRequest): Promise<string[]> {
  let ids = known.get(r);
  if (!ids) {
    ids = controlScope(r.env, r.ctx)
      .select<{ library_id: string }>("immich_server_library", { server_id: r.server.id }, { columns: ["library_id"], orderBy: [["as_default", "desc"], ["library_id", "asc"]] })
      .then((rows) => rows.map((x) => x.library_id));
    known.set(r, ids);
  }
  return ids;
}

export async function nativeJson<T>(r: ServerRequest, u: AppUser, path: string, init: RequestInit = {}): Promise<T> {
  const res = await nativeFetch(r, u, path, init);
  const body = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string } } | null;
  if (!res.ok || !body || body.data === undefined) throw new NativeError(res.status, body?.error?.code ?? "upstream_error");
  return body.data;
}

/**
 * The server's libraries this person is a member of, the one uploads go to
 * first. Being let onto a server does not show anyone else's photos: the
 * native API would refuse them, and signing in gave each person a library.
 */
export async function serverLibraries(r: ServerRequest, u: AppUser): Promise<string[]> {
  return (await rolesHere(r, u)).map(([id]) => id);
}

/** Where this person's uploads go: the first of the server's libraries that they may add to. */
export async function uploadLibrary(r: ServerRequest, u: AppUser): Promise<string | null> {
  return (await rolesHere(r, u)).find(([, role]) => role !== "viewer")?.[0] ?? null;
}

async function rolesHere(r: ServerRequest, u: AppUser): Promise<[string, LibraryRole][]> {
  const [on, viewer] = await Promise.all([librariesOn(r), viewerOf(r.env, r.ctx, u.userId)]);
  const rank = { owner: 0, editor: 1, viewer: 2 };
  // Their own before one shared with them.
  return on.flatMap((id): [string, LibraryRole][] => (viewer.libraries.has(id) ? [[id, viewer.libraries.get(id)!]] : [])).sort((a, b) => rank[a[1]] - rank[b[1]]);
}

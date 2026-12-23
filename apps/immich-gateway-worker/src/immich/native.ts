import { controlScope } from "@saas/photos-db";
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

export function nativeFetch(r: ServerRequest, u: AppUser, path: string, init: RequestInit = {}): Promise<Response> {
  if (!r.env.PHOTOS_WORKER) throw new NativeError(503, "photos_unavailable");
  const headers = new Headers(init.headers);
  headers.set("x-actor-subject-id", u.userId);
  headers.set("x-actor-subject-type", "user");
  headers.set("x-actor-email", u.email);
  headers.set("x-request-id", `ims_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`);
  return r.env.PHOTOS_WORKER.fetch(`https://photos.internal/v1/organizations/${r.ctx.orgId}${path}`, { ...init, headers });
}

export async function nativeJson<T>(r: ServerRequest, u: AppUser, path: string, init: RequestInit = {}): Promise<T> {
  const res = await nativeFetch(r, u, path, init);
  const body = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string } } | null;
  if (!res.ok || !body || body.data === undefined) throw new NativeError(res.status, body?.error?.code ?? "upstream_error");
  return body.data;
}

/** As nativeJson; null where there is nothing for this person, such as a library they are not in. */
export async function nativeOrNull<T>(r: ServerRequest, u: AppUser, path: string): Promise<T | null> {
  try {
    return await nativeJson<T>(r, u, path);
  } catch (err) {
    if (err instanceof NativeError && err.status === 404) return null;
    throw err;
  }
}

/** The server's libraries, the default (upload target) first. */
export async function serverLibraries(r: ServerRequest): Promise<string[]> {
  const rows = await controlScope(r.env, r.ctx).select<{ library_id: string; as_default: number }>("immich_server_library", { server_id: r.server.id }, { orderBy: [["as_default", "desc"]] });
  return rows.map((x) => x.library_id);
}

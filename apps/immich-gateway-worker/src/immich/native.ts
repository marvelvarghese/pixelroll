import { controlScope, encryptedOf, viewerOf, type LibraryRole } from "@saas/photos-db";
import type { AppUser } from "./auth.js";
import { immichError } from "./http.js";
import type { ServerRequest } from "./surface.js";

// Calls to the native photos API (design §2.3: the gateway never reads the
// index shards itself), as the signed-in app user, in the server's tenant.

export class NativeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** What the native API said, in words meant for people. */
    readonly said = "",
  ) {
    super(`native: ${code} (${status})`);
  }
}

/** The native API's refusal as Immich would put it: what is not there, or not theirs, is a 400 there. */
export function nativeFailure(err: NativeError): Response {
  if (err.code === "no_connections") return immichError(400, "This server has no storage yet. Ask its owner to add storage in PixelRoll.");
  if (err.code === "feature_off") return immichError(400, "This is not turned on for this server");
  if (err.status === 413) return immichError(413, err.said || "File too large", { "x-pixelroll-upload-hint": "camera-folders" });
  if (err.status === 415) return immichError(400, "Unsupported file type");
  if (err.status === 503) return immichError(503, "PixelRoll cannot answer right now. Try again in a moment.", { "retry-after": "30" });
  if (err.status >= 500) return immichError(500, "Something went wrong. Try again.");
  return immichError(err.status === 403 || err.status === 404 || err.status === 409 ? 400 : err.status, err.said || "Not found or no access");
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

/** A list a page at a time, up to `most`. */
export async function nativePages<T>(r: ServerRequest, u: AppUser, path: string, most = 20_000): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  do {
    const res = await nativeFetch(r, u, `${path}${cursor ? `${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}` : ""}`);
    const page = (await res.json().catch(() => null)) as { data?: T[]; meta?: { cursor?: string | null }; error?: { code?: string; message?: string } } | null;
    if (!res.ok || !page?.data) throw new NativeError(res.ok ? 502 : res.status, page?.error?.code ?? "upstream_error", page?.error?.message);
    out.push(...page.data);
    cursor = page.meta?.cursor ?? null;
  } while (cursor && out.length < most);
  return out;
}

export const sending = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/**
 * The libraries on the server, whoever asks, the one uploads go to first; read
 * once in a request. Not one that is encrypted, however it came to be here: the
 * apps have no key, and would send photos as they are.
 */
const known = new WeakMap<ServerRequest, Promise<string[]>>();
export function librariesOn(r: ServerRequest): Promise<string[]> {
  let ids = known.get(r);
  if (!ids) {
    ids = controlScope(r.env, r.ctx)
      .select<{ library_id: string }>("immich_server_library", { server_id: r.server.id }, { columns: ["library_id"], orderBy: [["as_default", "desc"], ["library_id", "asc"]] })
      .then(async (rows) => {
        const on = rows.map((x) => x.library_id);
        const sealed = await encryptedOf(r.env, r.ctx, on);
        return on.filter((id) => !sealed.has(id));
      });
    known.set(r, ids);
  }
  return ids;
}

export async function nativeJson<T>(r: ServerRequest, u: AppUser, path: string, init: RequestInit = {}): Promise<T> {
  const res = await nativeFetch(r, u, path, init);
  const body = (await res.json().catch(() => null)) as { data?: T; error?: { code?: string; message?: string } } | null;
  if (!res.ok || !body || body.data === undefined) throw new NativeError(res.ok ? 502 : res.status, body?.error?.code ?? "upstream_error", body?.error?.message);
  return body.data;
}

/**
 * The server's libraries this person is a member of, the one uploads go to
 * first. Being let onto a server does not show anyone else's photos: the
 * native API would refuse them, and signing in gave each person a library. Nor
 * one that is encrypted, however it came to be here: the apps have no key.
 */
export async function serverLibraries(r: ServerRequest, u: AppUser): Promise<string[]> {
  return (await rolesHere(r, u)).map(([id]) => id);
}

/** Where this person's uploads go: the first of the server's libraries that they may add to. */
export async function uploadLibrary(r: ServerRequest, u: AppUser): Promise<string | null> {
  return (await rolesHere(r, u)).find(([, role]) => role !== "viewer")?.[0] ?? null;
}

/** The server's libraries this person is in, and as what. */
export const rolesOn = async (r: ServerRequest, u: AppUser) => new Map(await rolesHere(r, u));

async function rolesHere(r: ServerRequest, u: AppUser): Promise<[string, LibraryRole][]> {
  const [on, viewer] = await Promise.all([librariesOn(r), viewerOf(r.env, r.ctx, u.userId)]);
  const rank = { owner: 0, editor: 1, viewer: 2 };
  // Their own before one shared with them.
  return on.flatMap((id): [string, LibraryRole][] => (viewer.libraries.has(id) ? [[id, viewer.libraries.get(id)!]] : [])).sort((a, b) => rank[a[1]] - rank[b[1]]);
}

/** As nativeJson; null where there is nothing for this person, such as a library they are not in. */
export async function nativeOrNull<T>(r: ServerRequest, u: AppUser, path: string, init?: RequestInit): Promise<T | null> {
  try {
    return await nativeJson<T>(r, u, path, init);
  } catch (err) {
    if (err instanceof NativeError && err.status === 404) return null;
    throw err;
  }
}

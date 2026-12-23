import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { IMMICH_PERMISSIONS } from "@saas/contracts/immich-operations";
import { controlScope, newId, type ImmichServerRow, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { audit } from "../events.js";
import { isGranted, newToken, sha256Hex, type AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { ImmichError } from "./http.js";
import { on } from "./surface.js";

// API keys of a virtual server (PXK-2), for Immich's own tools and scripts:
// each is one person's, for one server, with the permissions it was given.
// The key is shown once; its hash is kept.

const MOST = 50;

export interface KeyRow {
  id: string;
  user_id: string;
  name: string;
  permissions: string;
  created_at: number;
}

type Server = Pick<ImmichServerRow, "id" | "name">;

export async function createKey(env: Env, ctx: TenantContext, server: Server, userId: string, name: string, permissions: string[], requestId: string): Promise<{ row: KeyRow; secret: string } | null> {
  const c = controlScope(env, ctx);
  if ((await c.count("immich_api_key", { server_id: server.id, user_id: userId })) >= MOST) return null;
  const secret = newToken();
  const now = Date.now();
  const row: KeyRow = { id: newId("iak", now), user_id: userId, name, permissions: JSON.stringify(permissions), created_at: now };
  await c.insert("immich_api_key", { ...row, server_id: server.id, key_hash: await sha256Hex(secret) });
  await audit(env, ctx, "immich.api_key.created", server, `Made an API key for the Immich server “${server.name}”`, { actorId: userId, requestId, payload: { keyId: row.id, permissions } });
  return { row, secret };
}

export async function deleteKey(env: Env, ctx: TenantContext, server: Server, userId: string, id: string, requestId: string): Promise<boolean> {
  const n = await controlScope(env, ctx).delete("immich_api_key", { id, server_id: server.id, user_id: userId });
  if (n) await audit(env, ctx, "immich.api_key.revoked", server, `Deleted an API key of the Immich server “${server.name}”`, { actorId: userId, requestId, payload: { keyId: id } });
  return n > 0;
}

/** Permissions as asked for, each once; null for none, or one there is not. */
export function permissionsOf(v: unknown): string[] | null {
  return Array.isArray(v) && v.length > 0 && v.length <= IMMICH_PERMISSIONS.length && v.every((p) => typeof p === "string" && IMMICH_PERMISSIONS.includes(p)) ? [...new Set(v as string[])] : null;
}

const wire = (k: KeyRow) => {
  const at = new Date(k.created_at).toISOString();
  return { id: toImmichId(k.id), name: k.name, permissions: JSON.parse(k.permissions) as string[], createdAt: at, updatedAt: at };
};
const requestId = () => `ims_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;

/** A key hands on only what it has itself. */
function within(u: AppUser, permissions: string[], what = "Cannot grant permissions you do not have"): void {
  if (u.apiKey && !isGranted(u.apiKey.permissions, permissions)) throw new ImmichError(400, what);
}

const body = async (request: Request) => ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
const nameOf = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 100) : "");

on(
  "POST",
  "/api-keys",
  signedIn(async (r, u) => {
    const b = await body(r.request);
    const permissions = permissionsOf(b.permissions);
    if (!permissions) throw new ImmichError(400, "permissions: one or more of Immich's permissions");
    within(u, permissions);
    const made = await createKey(r.env, r.ctx, r.server, u.userId, nameOf(b.name) || "API Key", permissions, requestId());
    if (!made) throw new ImmichError(400, `Up to ${MOST} API keys; delete one first`);
    return { ...wire(made.row), secret: made.secret, apiKey: wire(made.row) };
  }),
);

on("GET", "/api-keys", signedIn(async (r, u) => (await controlScope(r.env, r.ctx).select<KeyRow>("immich_api_key", { server_id: r.server.id, user_id: u.userId }, { orderBy: [["id", "desc"]] })).map(wire)));

on(
  "GET",
  "/api-keys/me",
  signedIn(async (r, u) => {
    if (!u.apiKey) throw new ImmichError(403, "Not authenticated with an API Key");
    return wire((await controlScope(r.env, r.ctx).first<KeyRow>("immich_api_key", { id: u.apiKey.id }))!);
  }),
);

/** One of a person's own keys. */
const own = (h: (r: Parameters<Parameters<typeof signedIn>[0]>[0], u: AppUser, key: KeyRow) => unknown) =>
  signedIn(async (r, u) => {
    const id = fromImmichId(r.params.id!, "iak");
    const key = id && (await controlScope(r.env, r.ctx).first<KeyRow>("immich_api_key", { id, server_id: r.server.id, user_id: u.userId }));
    if (!key) throw new ImmichError(400, "API Key not found");
    return h(r, u, key);
  });

on("GET", "/api-keys/{id}", own((_r, _u, key) => wire(key)));

on(
  "PATCH",
  "/api-keys/{id}",
  own(async (r, u, key) => {
    const b = await body(r.request);
    const permissions = b.permissions === undefined ? (JSON.parse(key.permissions) as string[]) : permissionsOf(b.permissions);
    if (!permissions) throw new ImmichError(400, "permissions: one or more of Immich's permissions");
    if (b.permissions !== undefined) within(u, permissions);
    const next = { name: nameOf(b.name) || key.name, permissions: JSON.stringify(permissions) };
    await controlScope(r.env, r.ctx).update("immich_api_key", { id: key.id }, next);
    return wire({ ...key, ...next });
  }),
);

on(
  "POST",
  "/api-keys/{id}/rotate",
  own(async (r, u, key) => {
    within(u, JSON.parse(key.permissions) as string[], "Cannot rotate an API Key with permissions you do not have");
    const secret = newToken();
    await controlScope(r.env, r.ctx).update("immich_api_key", { id: key.id }, { key_hash: await sha256Hex(secret) });
    return { ...wire(key), secret, apiKey: wire(key) };
  }),
);

on("DELETE", "/api-keys/{id}", own(async (r, u, key) => void (await deleteKey(r.env, r.ctx, r.server, u.userId, key.id, requestId()))));

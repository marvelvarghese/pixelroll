import { controlScope, newId, type ImmichServerRow, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { audit } from "../events.js";
import { mayUse } from "../server-access.js";
import { ImmichError } from "./http.js";

// Immich sign-in for a virtual server (PX-19). App passwords are PBKDF2-SHA256
// (100,000 iterations, 16-byte salt); session tokens are 32 random bytes, kept
// only as their SHA-256, and so are API keys. The app may send its token as a
// bearer, as `x-immich-user-token`, or in the `immich_access_token` cookie.

const ITERATIONS = 100_000;
const enc = new TextEncoder();

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(salt), iterations }, key, 256));
}

/** `pbkdf2$<iterations>$<salt b64url>$<hash hex>` */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERATIONS}$${b64url(salt)}$${await pbkdf2(password, salt, ITERATIONS)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, it, salt, want] = stored.split("$");
  if (alg !== "pbkdf2" || !it || !salt || !want) return false;
  const raw = Uint8Array.from(atob(salt.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const got = await pbkdf2(password, raw, Number(it));
  // Constant time over equal-length hex strings.
  let diff = got.length ^ want.length;
  for (let i = 0; i < Math.min(got.length, want.length); i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

/** A new app password: four groups of five, easy to type on a phone. */
export function newAppPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join("")).join("-");
}

export function newToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

const TOKEN_COOKIE_RE = /(?:^|;\s*)immich_access_token=([^;]+)/;
const USER_ID_RE = /^usr_([0-9a-f]{32})$/;
const APP_VERSION_RE = /^immich-(?:android|ios|unknown)\/(\S{1,60})$/;
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** A page elsewhere that makes a browser send its cookie along. */
function crossOrigin(request: Request): boolean {
  if (SAFE.has(request.method)) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = request.headers.get("origin");
  return origin !== null && origin !== new URL(request.url).origin;
}

/** The session token the app sent, wherever it put it. */
export function tokenOf(request: Request): string | null {
  const q = new URL(request.url).searchParams;
  const auth = request.headers.get("authorization");
  const explicit = request.headers.get("x-immich-user-token") ?? request.headers.get("x-immich-session-token") ?? q.get("sessionKey") ?? (auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7) : null);
  if (explicit?.trim()) return explicit.trim();
  const m = TOKEN_COOKIE_RE.exec(request.headers.get("cookie") ?? "");
  if (!m) return null;
  if (crossOrigin(request)) throw new ImmichError(403, "Cross-origin request blocked");
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

/** The API key sent, if any. */
export const keyOf = (request: Request): string | null => request.headers.get("x-api-key") ?? new URL(request.url).searchParams.get("apiKey");

export interface AppUser {
  userId: string;
  email: string;
  name: string | null;
  isAdmin: boolean;
  /** The device's session; null for an API key. */
  sessionId: string | null;
  /** The key used instead of a session, and what it may do. */
  apiKey: { id: string; permissions: string[] } | null;
}

/** What the device says it is. */
export interface Device {
  type: string;
  os: string;
  appVersion: string | null;
}
export function deviceOf(request: Request): Device {
  const say = (h: string) => (request.headers.get(h) ?? "").slice(0, 100);
  return { type: say("devicemodel"), os: say("devicetype"), appVersion: APP_VERSION_RE.exec(request.headers.get("user-agent") ?? "")?.[1] ?? null };
}

export interface NewSession {
  id: string;
  token: string;
  createdAt: number;
}

/** Creates a session for a person on a server. */
export async function startSession(
  env: Env,
  ctx: TenantContext,
  server: ImmichServerRow,
  user: { userId: string; email: string; name?: string | null },
  device: Device,
  opts: { parentId?: string; expiresAt?: number | null } = {},
  now = Date.now(),
): Promise<NewSession> {
  const token = newToken();
  const id = newId("iss", now);
  const c = controlScope(env, ctx);
  const known = await c.first("immich_user", { server_id: server.id, user_id: user.userId });
  await c.atomically([
    c.insertStatement("immich_session", { id, server_id: server.id, user_id: user.userId, token_hash: await sha256Hex(token), device_type: device.type || null, last_seen_at: now, created_at: now }),
    c.insertStatement("immich_session_device", { session_id: id, server_id: server.id, user_id: user.userId, os: device.os || null, app_version: device.appVersion, parent_id: opts.parentId ?? null, expires_at: opts.expiresAt ?? null }),
    known
      ? c.updateStatement("immich_user", { server_id: server.id, user_id: user.userId }, { email: user.email })
      : c.insertStatement("immich_user", { server_id: server.id, user_id: user.userId, email: user.email, name: user.name ?? null, created_at: now }),
  ]);
  await audit(env, ctx, "immich.session.created", server, `Signed in to the Immich server “${server.name}”`, { actorId: user.userId, requestId: `ims_${id.slice(4)}`, payload: { sessionId: id } });
  return { id, token, createdAt: now };
}

/** Ends sessions, and those they made; answers how many of the asked ones there were. */
export async function endSessions(env: Env, ctx: TenantContext, where: { server_id: string; user_id?: string; id?: string }, keep?: string | null): Promise<number> {
  const c = controlScope(env, ctx);
  const { id, ...whose } = where;
  const mine = (await c.select<{ id: string }>("immich_session", { ...whose, ...(id ? { id } : {}) }, { columns: ["id"] })).map((s) => s.id).filter((s) => s !== keep);
  if (mine.length === 0) return 0;
  const made = (await c.select<{ session_id: string }>("immich_session_device", { server_id: where.server_id, parent_id: { in: mine } }, { columns: ["session_id"] })).map((s) => s.session_id).filter((s) => s !== keep);
  const all = { in: [...new Set([...mine, ...made])] };
  await c.atomically([c.deleteStatement("immich_sync_ack", { server_id: where.server_id, session_id: all }), c.deleteStatement("immich_session", { server_id: where.server_id, id: all }), c.deleteStatement("immich_session_device", { server_id: where.server_id, session_id: all })]);
  return mine.length;
}

const unavailable = () => new ImmichError(503, "PixelRoll cannot check your account right now. Try again in a moment.", { "retry-after": "30" });

/** What someone is on a server now, or throws: 401, or 503 when that could not be found out, which signs nobody out. */
export async function requireUse(env: Env, ctx: TenantContext, serverId: string, userId: string, refusal: string): Promise<"admin" | "user"> {
  const may = await mayUse(env, ctx, serverId, userId, `ims_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`);
  if (may.ok) return may.role;
  throw may.unknown ? unavailable() : new ImmichError(401, refusal);
}

/**
 * Who this request is from, or throws. Asked again each time: someone taken off
 * the server or out of the workspace, and a session or key that was ended, is
 * refused at the next request.
 */
export async function authenticate(env: Env, ctx: TenantContext, server: ImmichServerRow, request: Request, now = Date.now()): Promise<AppUser> {
  const token = tokenOf(request);
  const key = token ? null : keyOf(request);
  const given = token ?? key;
  if (!given) throw new ImmichError(401, "Authentication required");
  const refusal = token ? "Invalid user token" : "Invalid API key";
  if (given.length > 200) throw new ImmichError(401, refusal);
  const c = controlScope(env, ctx);
  const at = { server_id: server.id };
  const hash = await sha256Hex(given);
  const s = token ? await c.first<{ id: string; user_id: string; last_seen_at: number }>("immich_session", { ...at, token_hash: hash }) : null;
  const k = key ? await c.first<{ id: string; user_id: string; permissions: string }>("immich_api_key", { ...at, key_hash: hash }) : null;
  const found = s ?? k;
  if (!found) throw new ImmichError(401, refusal);
  const [u, device, role] = await Promise.all([
    c.first<{ email: string; name: string | null }>("immich_user", { ...at, user_id: found.user_id }),
    s ? c.first<{ app_version: string | null; expires_at: number | null }>("immich_session_device", { session_id: s.id }) : null,
    requireUse(env, ctx, server.id, found.user_id, refusal),
  ]);
  if (device && device.expires_at !== null && device.expires_at <= now) {
    await endSessions(env, ctx, { ...at, id: found.id });
    throw new ImmichError(401, refusal);
  }
  if (s) {
    // Last seen, at most once a minute; and the app's version when it has been updated.
    if (now - s.last_seen_at > 60_000) await c.update("immich_session", { id: s.id }, { last_seen_at: now });
    const is = deviceOf(request);
    if (device && is.appVersion && is.appVersion !== device.app_version) await c.update("immich_session_device", { session_id: s.id }, { app_version: is.appVersion, ...(is.os ? { os: is.os } : {}) });
  }
  return { userId: found.user_id, email: u?.email ?? "", name: u?.name ?? null, isAdmin: role === "admin", sessionId: s?.id ?? null, apiKey: k ? { id: k.id, permissions: JSON.parse(k.permissions) as string[] } : null };
}

/** Whether a key with these permissions may do all of that. */
export const isGranted = (has: string[], asked: string[]): boolean => has.includes("all") || asked.every((p) => has.includes(p));

/** `usr_<32 hex>` (identity's public ids) as the UUID the app expects. */
export function userUuid(userId: string): string {
  const h = USER_ID_RE.exec(userId)?.[1] ?? "0".repeat(32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Back again; null for anything that is not a UUID. */
export function userIdOf(uuid: string): string | null {
  const h = uuid.toLowerCase();
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(h) ? `usr_${h.replace(/-/g, "")}` : null;
}

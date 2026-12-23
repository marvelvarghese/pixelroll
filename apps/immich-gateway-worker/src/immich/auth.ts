import { controlScope, newId, type ImmichServerRow, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { mayUse } from "../server-access.js";

// Immich sign-in for a virtual server (PX-19). App passwords are PBKDF2-SHA256
// (100,000 iterations, 16-byte salt); session tokens are 32 random bytes, kept
// only as their SHA-256. The app may send its token as a bearer, as
// `x-immich-user-token`, or in the `immich_access_token` cookie.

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

/** The token the app sent, wherever it put it. */
export function tokenOf(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim() || null;
  const header = request.headers.get("x-immich-user-token");
  if (header) return header.trim();
  const cookie = request.headers.get("cookie") ?? "";
  const m = TOKEN_COOKIE_RE.exec(cookie);
  return m ? decodeURIComponent(m[1]!) : null;
}

export interface AppUser {
  sessionId: string;
  userId: string;
  email: string;
  name: string | null;
  isAdmin: boolean;
}

/** Creates a session for a user on a server and returns its token. */
export async function startSession(
  env: Env,
  ctx: TenantContext,
  server: ImmichServerRow,
  user: { userId: string; email: string; name?: string | null },
  device: { type?: string | null } = {},
  now = Date.now(),
): Promise<string> {
  const token = newToken();
  const c = controlScope(env, ctx);
  const known = await c.first("immich_user", { server_id: server.id, user_id: user.userId });
  await c.atomically([
    c.insertStatement("immich_session", {
      id: newId("iss", now), server_id: server.id, user_id: user.userId, token_hash: await sha256Hex(token),
      device_type: device.type ?? null, last_seen_at: now, created_at: now,
    }),
    known
      ? c.updateStatement("immich_user", { server_id: server.id, user_id: user.userId }, { email: user.email })
      : c.insertStatement("immich_user", { server_id: server.id, user_id: user.userId, email: user.email, name: user.name ?? null, created_at: now }),
  ]);
  return token;
}

/**
 * The signed-in app user for this request on this server, or null. Asked again
 * each time: someone taken off the server or out of the workspace is refused at
 * once. `unknown` when that could not be found out: the app must not sign them
 * out for it, as a 401 would.
 */
export async function authenticate(env: Env, ctx: TenantContext, server: ImmichServerRow, request: Request, now = Date.now()): Promise<AppUser | null | "unknown"> {
  const token = tokenOf(request);
  if (!token || token.length > 200) return null;
  const c = controlScope(env, ctx);
  const s = await c.first<{ id: string; user_id: string; last_seen_at: number }>("immich_session", { server_id: server.id, token_hash: await sha256Hex(token) });
  if (!s) return null;
  const [u, may] = await Promise.all([
    c.first<{ email: string; name: string | null }>("immich_user", { server_id: server.id, user_id: s.user_id }),
    mayUse(env, ctx, server.id, s.user_id, `ims_${s.id.slice(4)}`),
  ]);
  if (!may.ok) return may.unknown ? "unknown" : null;
  // Last seen, at most once a minute.
  if (now - s.last_seen_at > 60_000) await c.update("immich_session", { id: s.id }, { last_seen_at: now });
  return { sessionId: s.id, userId: s.user_id, email: u?.email ?? "", name: u?.name ?? null, isAdmin: may.role === "admin" };
}

/** `usr_<32 hex>` (identity's public ids) as the UUID the app expects. */
export function userUuid(userId: string): string {
  const h = USER_ID_RE.exec(userId)?.[1] ?? "0".repeat(32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

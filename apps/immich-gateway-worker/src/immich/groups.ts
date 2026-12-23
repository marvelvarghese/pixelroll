import { controlScope, libraryFeatures } from "@saas/photos-db";
import { sourceUrl } from "@saas/contracts/source";
import { authenticate, deviceOf, endSessions, isGranted, requireUse, sha256Hex, startSession, userUuid, verifyPassword, type AppUser } from "./auth.js";
import type { Env } from "../env.js";
import { ImmichError, immichError, immichJson } from "./http.js";
import { librariesOn, serverLibraries } from "./native.js";
import { visitorOf, type Visitor } from "./visitor.js";
import { on, type Handler, type ServerRequest } from "./surface.js";

// PX-19: the groups the pinned app needs to sign in and look around (immich-
// server design §2.3, USED-ENDPOINTS.md): server, public config, auth, OAuth,
// users/me. Shapes are Immich v4.0.1's.

export const PINNED = { major: 4, minor: 0, patch: 1, featureLevel: 5 };

/**
 * Wraps a handler for someone signed in. What the pinned API asks of the
 * operation is asked here, for all of them: an admin, or a key that may do it.
 * `visitor` answers someone with a shared link, where the API lets one in.
 */
export function signedIn(h: (r: ServerRequest, u: AppUser) => unknown, visitor?: (r: ServerRequest, v: Visitor) => unknown): Handler {
  return async (r) => {
    // Someone with a shared link is only that, whoever else they are.
    const v = await visitorOf(r);
    if (v) {
      if (!r.op.link || !visitor) throw new ImmichError(403, "Forbidden");
      return visitor(r, v);
    }
    const u = await authenticate(r.env, r.ctx, r.server, r.request);
    if (r.op.admin && !u.isAdmin) throw new ImmichError(403, "Forbidden");
    if (u.apiKey && r.op.need !== "any" && !isGranted(u.apiKey.permissions, [r.op.need])) throw new ImmichError(403, `Missing required permission: ${r.op.need}`);
    return h(r, u);
  };
}

/** For what only a device can do. */
export function sessionOf(u: AppUser): string {
  if (!u.sessionId) throw new ImmichError(403, "This endpoint can only be used with a session token");
  return u.sessionId;
}

/** The session's cookies, for a client that is a browser. */
function withCookies(r: ServerRequest, token: string, type: "password" | "oauth", body: unknown): Response {
  const res = immichJson(body, r.op.status);
  const path = r.url.pathname.slice(0, r.url.pathname.indexOf("/api/")) || "/";
  const age = 400 * 86_400;
  for (const [name, value, readable] of [["immich_access_token", token, false], ["immich_auth_type", type, false], ["immich_is_authenticated", "true", true]] as const) {
    res.headers.append("set-cookie", `${name}=${value}; Path=${path}; Max-Age=${age}; Secure; SameSite=Lax${readable ? "" : "; HttpOnly"}`);
  }
  return res;
}

function loginResponse(token: string, u: { userId: string; email: string; name: string | null; isAdmin: boolean }) {
  return {
    accessToken: token,
    userId: userUuid(u.userId),
    userEmail: u.email,
    name: u.name ?? u.email.split("@")[0],
    isAdmin: u.isAdmin,
    isOnboarded: true,
    profileImagePath: "",
    shouldChangePassword: false,
  };
}

// ── server ──────────────────────────────────────────────────────────────────

on("GET", "/server/version", () => immichJson({ major: PINNED.major, minor: PINNED.minor, patch: PINNED.patch, prerelease: null, featureLevel: PINNED.featureLevel }));

// PXO-1: AGPL-3.0 §13. The app's "About" page reads this; it names the source
// of what this server runs. Immich asks for a session here; the gateway answers
// without one, since nothing in it is the user's.
on("GET", "/server/about", (r) => {
  const source = sourceUrl(r.env);
  return immichJson({
    version: `v${PINNED.major}.${PINNED.minor}.${PINNED.patch}`,
    versionUrl: source,
    licensed: false,
    repository: source.replace(/^https:\/\/github\.com\//, ""),
    repositoryUrl: source,
    sourceUrl: source,
    thirdPartySourceUrl: source,
  });
});

/**
 * What the server's libraries can do with the models connected to them
 * (PXI-3): this person's libraries, or all on the server where Immich asks
 * without a session. Which library it is, is never said.
 */
export const aiFeatures = async (r: ServerRequest, u: AppUser | null) => libraryFeatures(controlScope(r.env, r.ctx), u ? await serverLibraries(r, u) : await librariesOn(r));

/** Someone without a name is listed from this many photos on, as in Immich and its app. */
export const MIN_FACES = 3;

/** The map's styles; one does for both. The app shows no map without them. */
const mapStyles = (env: Env) => {
  const [light, dark] = [env.MAP_LIGHT_STYLE_URL, env.MAP_DARK_STYLE_URL].map((s) => (s?.startsWith("https://") ? s : undefined));
  return light || dark ? { light: light ?? dark!, dark: dark ?? light! } : null;
};

on("GET", "/server/features", async (r) => {
  const ai = await aiFeatures(r, null);
  return immichJson({
    configFile: false, duplicateDetection: false, email: false, facialRecognition: ai.faces, importFaces: false, map: mapStyles(r.env) !== null,
    oauth: true, oauthAutoLaunch: false, ocr: ai.ocr, passwordLogin: true, realtimeTranscoding: false, reverseGeocoding: true,
    search: true, sidecar: false, smartSearch: ai.smartSearch, trash: true,
  });
});

on("GET", "/server/config", (r) =>
  immichJson({
    externalDomain: "", isInitialized: true, isOnboarded: true, loginPageMessage: `PixelRoll · ${r.server.name}`, maintenanceMode: false,
    mapDarkStyleUrl: mapStyles(r.env)?.dark ?? "", mapLightStyleUrl: mapStyles(r.env)?.light ?? "", minFaces: MIN_FACES, oauthButtonText: "Sign in with PixelRoll", publicUsers: false, trashDays: 30, userDeleteDelay: 7,
  }),
);

on("GET", "/server/media-types", () =>
  immichJson({
    image: [".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".avif", ".gif", ".tif", ".tiff"],
    video: [".mp4", ".mov"],
    sidecar: [],
  }),
);

on("GET", "/public/config", () =>
  immichJson({
    ffmpeg: { realtime: { enabled: false } },
    map: { darkStyle: "", enabled: false, lightStyle: "" },
    oauth: { autoLaunch: false, buttonText: "Sign in with PixelRoll", enabled: true },
    passkey: { enabled: false },
    passwordLogin: { enabled: true },
    server: { loginPageMessage: "" },
  }),
);

// ── auth ────────────────────────────────────────────────────────────────────

on("POST", "/auth/login", async (r) => {
  const b = (await r.request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  const email = typeof b?.email === "string" ? b.email.trim().toLowerCase() : "";
  const password = typeof b?.password === "string" ? b.password.trim() : "";
  if (!email || !password) return immichError(400, "email and password are required");
  const c = controlScope(r.env, r.ctx);
  const candidates = await c.select<{ id: string; user_id: string; password_hash: string }>("immich_app_password", { server_id: r.server.id, email });
  for (const p of candidates) {
    if (await verifyPassword(password, p.password_hash)) {
      const role = await requireUse(r.env, r.ctx, r.server.id, p.user_id, "Incorrect email or password");
      const now = Date.now();
      await c.update("immich_app_password", { id: p.id }, { last_used_at: now });
      const { token } = await startSession(r.env, r.ctx, r.server, { userId: p.user_id, email }, deviceOf(r.request), {}, now);
      return withCookies(r, token, "password", loginResponse(token, { userId: p.user_id, email, name: null, isAdmin: role === "admin" }));
    }
  }
  return immichError(401, "Incorrect email or password");
});

on(
  "POST",
  "/auth/logout",
  signedIn(async (r, u) => {
    if (u.sessionId) await endSessions(r.env, r.ctx, { server_id: r.server.id, id: u.sessionId });
    return immichJson({ successful: true, redirectUri: "/auth/login?autoLaunch=0" });
  }),
);

on("POST", "/auth/validateToken", signedIn(() => immichJson({ authStatus: true })));
on("GET", "/auth/status", signedIn(() => immichJson({ password: true, pinCode: false, isElevated: false })));

// ── OAuth through PixelRoll sign-in ─────────────────────────────────────────

const APP_REDIRECT_RE = /^app\.immich:\/\/\/oauth-callback$/;

on("POST", "/oauth/authorize", async (r) => {
  const b = (await r.request.json().catch(() => null)) as { redirectUri?: unknown; state?: unknown; codeChallenge?: unknown } | null;
  const redirectUri = typeof b?.redirectUri === "string" ? b.redirectUri : "";
  if (!APP_REDIRECT_RE.test(redirectUri)) return immichError(400, "Unsupported redirect URI");
  const console = (r.env.CONSOLE_URL ?? "").replace(/\/+$/, "");
  const url = new URL(`${console || "https://invalid.example"}/immich/authorize`);
  url.searchParams.set("server", r.server.slug);
  url.searchParams.set("redirect_uri", redirectUri);
  if (typeof b?.state === "string" && b.state.length <= 200) url.searchParams.set("state", b.state);
  if (typeof b?.codeChallenge === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(b.codeChallenge)) url.searchParams.set("code_challenge", b.codeChallenge);
  return immichJson({ url: url.toString() }, 201);
});

async function s256(verifier: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...d)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

on("POST", "/oauth/callback", async (r) => {
  const b = (await r.request.json().catch(() => null)) as { url?: unknown; codeVerifier?: unknown } | null;
  let code: string | null = null;
  try {
    code = new URL(String(b?.url ?? "")).searchParams.get("code");
  } catch {
    code = null;
  }
  if (!code || code.length > 200) return immichError(400, "No code in the callback URL");
  const c = controlScope(r.env, r.ctx);
  const hash = await sha256Hex(code);
  const row = await c.first<{ user_id: string; email: string; code_challenge: string | null; expires_at: number }>("immich_oauth_code", { server_id: r.server.id, code_hash: hash });
  await c.delete("immich_oauth_code", { code_hash: hash }); // single use
  if (!row || row.expires_at < Date.now()) return immichError(401, "This sign-in link has expired. Try again.");
  if (row.code_challenge) {
    if (typeof b?.codeVerifier !== "string" || (await s256(b.codeVerifier)) !== row.code_challenge) return immichError(401, "The sign-in could not be verified");
  }
  const role = await requireUse(r.env, r.ctx, r.server.id, row.user_id, "You are not one of the people this server is for");
  const { token } = await startSession(r.env, r.ctx, r.server, { userId: row.user_id, email: row.email }, deviceOf(r.request));
  return withCookies(r, token, "oauth", loginResponse(token, { userId: row.user_id, email: row.email, name: null, isAdmin: role === "admin" }));
});

// ── users ───────────────────────────────────────────────────────────────────

on(
  "GET",
  "/users/me",
  signedIn((r, u) => {
    const at = new Date(r.server.created_at).toISOString();
    return immichJson({
      id: userUuid(u.userId), email: u.email, name: u.name ?? u.email.split("@")[0], isAdmin: u.isAdmin, avatarColor: "primary",
      profileImagePath: "", profileChangedAt: at, createdAt: at, updatedAt: at, deletedAt: null, oauthId: null, shouldChangePassword: false,
      status: "active", storageLabel: null, quotaSizeInBytes: null, quotaUsageInBytes: null, license: null, clusterGroupId: userUuid(u.userId),
    });
  }),
);

/** What the app shows and hides. The same for everyone until they can be changed, but for people: those need a model that finds faces. */
export const preferencesOf = async (r: ServerRequest, u: AppUser) => {
  const people = (await aiFeatures(r, u)).faces;
  return {
    albums: { defaultAssetOrder: "desc" },
    appriseNotifications: { albumInvite: false, albumUpdate: false, enabled: false, tag: "", urls: [], useServerConfig: true },
    cast: { gCastEnabled: false },
    download: { archiveSize: 4 * 1024 ** 3, includeEmbeddedVideos: false },
    emailNotifications: { albumInvite: false, albumUpdate: false, enabled: false },
    folders: { enabled: true, sidebarWeb: false },
    memories: { duration: 5, enabled: true, sidebarWeb: false },
    people: { enabled: people, sidebarWeb: people, updateStrategy: "self" },
    purchase: { hideBuyButtonUntil: "2100-01-01T00:00:00.000Z", showSupportBadge: false },
    ratings: { enabled: true },
    recentlyAdded: { sidebarWeb: false },
    sharedLinks: { enabled: true, sidebarWeb: false },
    tags: { enabled: true, sidebarWeb: false },
  };
};
on("GET", "/users/me/preferences", signedIn(preferencesOf));

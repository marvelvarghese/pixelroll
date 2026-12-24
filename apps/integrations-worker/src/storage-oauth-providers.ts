import type { Env } from "./env.js";

// OAuth storage providers (storage-hub design §4). One flow serves them all
// (storage-custody.ts); what differs is here: endpoints, scopes per access
// level, and how to name the account that was connected.

export interface TokenAnswer {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  id_token?: string;
  [k: string]: unknown;
}

export interface OAuthProvider {
  id: string;
  displayName: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** The app registered for this access level; null when the owner has not set one up. */
  client(env: Env, access: string): { id: string; secret: string } | null;
  /** Scopes per access level; the first level is the default and the narrowest. */
  access: Record<string, string[]>;
  /** Sent with the consent redirect. */
  params: Record<string, string>;
  /** Which asked-for scopes must be in the answer; a user can untick some. */
  required(access: string): string[];
  /** Send a PKCE challenge. Dropbox documents it in place of the client secret, not beside it. */
  pkce: boolean;
  /**
   * The provider's access token has no end and there is no refresh token: the
   * access token itself is what is kept.
   */
  lasting?: true;
  /**
   * For a provider with several API servers: which one has this account, from
   * what came back with the browser. Null refuses the answer. It is kept as the
   * fact `apiHost`, and `tokenUrl` is asked there.
   */
  apiHost?(callback: URLSearchParams): string | null;
  /**
   * Takes the whole grant back at the provider, where it can be asked to. What a
   * person gave is one grant to this app, wherever here it is used.
   */
  takeBack?(t: { refreshToken: string; accessToken(): Promise<string | null> }, client: { id: string; secret: string }, fetchFn: (input: string, init?: RequestInit) => Promise<Response>): Promise<boolean>;
  /** Public facts about the account, for the console. Best effort: no name is no failure. */
  identify(t: TokenAnswer, fetchFn: (input: string, init?: RequestInit) => Promise<Response>, apiHost: string | null): Promise<Record<string, string>>;
}

/** The claims of an id token that came straight from the token endpoint over TLS. */
export function idTokenClaims(t: TokenAnswer): Record<string, unknown> {
  try {
    const part = String(t.id_token).split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0)))) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const pair = (id: string | undefined, secret: string | undefined) => (id && secret ? { id, secret } : null);

const form = (v: Record<string, string>): RequestInit => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(v).toString() });

const DRIVE = "https://www.googleapis.com/auth/";

const googleDrive: OAuthProvider = {
  id: "google-drive",
  displayName: "Google Drive",
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  client: (env) => pair(env.GOOGLE_DRIVE_CLIENT_ID, env.GOOGLE_DRIVE_CLIENT_SECRET),
  access: {
    // Only files the app creates: the least-privileged Drive scope (risk PXH-A).
    app: [`${DRIVE}drive.file`, "openid", "email"],
    // Reads everything, still writes only its own files. A restricted scope: the owner's client needs Google's verification.
    full: [`${DRIVE}drive.file`, `${DRIVE}drive.readonly`, "openid", "email"],
  },
  params: { access_type: "offline", prompt: "consent" },
  pkce: true,
  required: (access) => (access === "full" ? [`${DRIVE}drive.file`, `${DRIVE}drive.readonly`] : [`${DRIVE}drive.file`]),
  identify: async (t) => {
    const email = idTokenClaims(t).email;
    return typeof email === "string" ? { accountEmail: email } : {};
  },
  // https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke
  takeBack: async (t, _client, fetchFn) => (await fetchFn("https://oauth2.googleapis.com/revoke", form({ token: t.refreshToken }))).ok,
};

const DROPBOX_SCOPES = ["account_info.read", "files.metadata.read", "files.content.read", "files.content.write"];

const dropbox: OAuthProvider = {
  id: "dropbox",
  displayName: "Dropbox",
  authorizeUrl: "https://www.dropbox.com/oauth2/authorize",
  tokenUrl: "https://api.dropboxapi.com/oauth2/token",
  // How much an app sees is fixed when it is registered, not asked for in a
  // scope, so each access level is an app of its own.
  client: (env, access) => (access === "full" ? pair(env.DROPBOX_FULL_CLIENT_ID, env.DROPBOX_FULL_CLIENT_SECRET) : pair(env.DROPBOX_CLIENT_ID, env.DROPBOX_CLIENT_SECRET)),
  access: { app: DROPBOX_SCOPES, full: DROPBOX_SCOPES },
  params: { token_access_type: "offline" },
  pkce: false,
  required: () => DROPBOX_SCOPES,
  identify: async (t, fetchFn) => {
    const res = await fetchFn("https://api.dropboxapi.com/2/users/get_current_account", { method: "POST", headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json" }, body: "null" });
    const email = res.ok ? ((await res.json()) as { email?: unknown }).email : undefined;
    return typeof email === "string" ? { accountEmail: email } : {};
  },
  // Ends the access token it is asked with, and the refresh token that belongs to it.
  takeBack: async (t, _client, fetchFn) => {
    const token = await t.accessToken();
    return token !== null && (await fetchFn("https://api.dropboxapi.com/2/auth/token/revoke", { method: "POST", headers: { authorization: `Bearer ${token}` } })).ok;
  },
};

// Personal and work or school accounts alike. The app keeps to its own folder;
// `full` adds reading, never writing, the rest. No permission here needs an
// administrator's consent by default.
const onedrive: OAuthProvider = {
  id: "onedrive",
  displayName: "OneDrive",
  authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  client: (env) => pair(env.ONEDRIVE_CLIENT_ID, env.ONEDRIVE_CLIENT_SECRET),
  access: {
    app: ["offline_access", "openid", "email", "Files.ReadWrite.AppFolder"],
    full: ["offline_access", "openid", "email", "Files.ReadWrite.AppFolder", "Files.Read"],
  },
  // Several accounts can be connected, so always ask which.
  params: { prompt: "select_account" },
  pkce: true,
  required: (access) => (access === "full" ? ["Files.ReadWrite.AppFolder", "Files.Read"] : ["Files.ReadWrite.AppFolder"]),
  identify: async (t) => {
    const c = idTokenClaims(t);
    const name = [c.email, c.preferred_username].find((v) => typeof v === "string" && v);
    return name ? { accountEmail: String(name) } : {};
  },
};

// What an app may do in Box is set when it is registered, and it is all or
// nothing: reading and writing every file. Which files PixelRoll looks at is
// its own restraint. Each refresh token works once, and for 60 days.
const box: OAuthProvider = {
  id: "box",
  displayName: "Box",
  authorizeUrl: "https://account.box.com/api/oauth2/authorize",
  tokenUrl: "https://api.box.com/oauth2/token",
  client: (env) => pair(env.BOX_CLIENT_ID, env.BOX_CLIENT_SECRET),
  access: { app: [], full: [] },
  params: {},
  pkce: false,
  required: () => [],
  identify: async (t, fetchFn) => {
    const res = await fetchFn("https://api.box.com/2.0/users/me?fields=login", { headers: { authorization: `Bearer ${t.access_token}` } });
    const login = res.ok ? ((await res.json()) as { login?: unknown }).login : undefined;
    return typeof login === "string" ? { accountEmail: login } : {};
  },
  // https://developer.box.com/reference/post-oauth2-revoke
  takeBack: async (t, client, fetchFn) => (await fetchFn("https://api.box.com/oauth2/revoke", form({ client_id: client.id, client_secret: client.secret, token: t.refreshToken }))).ok,
};

const PCLOUD_HOSTS = ["api.pcloud.com", "eapi.pcloud.com"];

// An account's data is in the United States or in Europe, each with an API
// server of its own that the browser brings back. It comes through the address
// bar, so only the two documented names are taken: the app's secret is sent there.
const pcloud: OAuthProvider = {
  id: "pcloud",
  displayName: "pCloud",
  authorizeUrl: "https://my.pcloud.com/oauth2/authorize",
  tokenUrl: "https://api.pcloud.com/oauth2_token",
  client: (env) => pair(env.PCLOUD_CLIENT_ID, env.PCLOUD_CLIENT_SECRET),
  access: { app: [], full: [] },
  // Several accounts can be connected, so always ask.
  params: { force_reapprove: "1" },
  pkce: false,
  required: () => [],
  lasting: true,
  apiHost: (q) => {
    const host = q.get("hostname") ?? "api.pcloud.com";
    return PCLOUD_HOSTS.includes(host) ? host : null;
  },
  identify: async (t, fetchFn, apiHost) => {
    // `logout` first: pCloud signs in the connection, and it may have been someone else's.
    const res = await fetchFn(`https://${apiHost}/userinfo`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ logout: "1", access_token: String(t.access_token) }).toString() });
    const email = res.ok ? ((await res.json()) as { email?: unknown }).email : undefined;
    return typeof email === "string" ? { accountEmail: email } : {};
  },
};

// Not storage: a person's sign-in to choose photos in Google Photos (PXM-5), kept
// by the same flow. The scope covers what they pick and nothing else. A client of
// its own, so that ending this never touches a Drive connection.
const googlePhotos: OAuthProvider = {
  ...googleDrive,
  id: "google-photos",
  displayName: "Google Photos",
  client: (env) => pair(env.GOOGLE_PHOTOS_CLIENT_ID, env.GOOGLE_PHOTOS_CLIENT_SECRET),
  access: { pick: [`${DRIVE}photospicker.mediaitems.readonly`, "openid", "email"] },
  required: () => [`${DRIVE}photospicker.mediaitems.readonly`],
};

export const OAUTH_PROVIDERS: Record<string, OAuthProvider> = Object.fromEntries([googleDrive, dropbox, onedrive, box, pcloud, googlePhotos].map((p) => [p.id, p]));

export function oauthProvider(id: string): OAuthProvider | null {
  return Object.hasOwn(OAUTH_PROVIDERS, id) ? OAUTH_PROVIDERS[id]! : null;
}

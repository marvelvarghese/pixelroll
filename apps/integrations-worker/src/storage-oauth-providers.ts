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
  client(env: Env): { id: string; secret: string } | null;
  /** Scopes per access level; the first level is the default and the narrowest. */
  access: Record<string, string[]>;
  /** Sent with the consent redirect. */
  params: Record<string, string>;
  /** Which asked-for scopes must be in the answer; a user can untick some. */
  required(access: string): string[];
  /** Public facts about the account, for the console. */
  identify(t: TokenAnswer): Record<string, string>;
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

const DRIVE = "https://www.googleapis.com/auth/";

const googleDrive: OAuthProvider = {
  id: "google-drive",
  displayName: "Google Drive",
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  client: (env) => (env.GOOGLE_DRIVE_CLIENT_ID && env.GOOGLE_DRIVE_CLIENT_SECRET ? { id: env.GOOGLE_DRIVE_CLIENT_ID, secret: env.GOOGLE_DRIVE_CLIENT_SECRET } : null),
  access: {
    // Only files the app creates: the least-privileged Drive scope (risk PXH-A).
    app: [`${DRIVE}drive.file`, "openid", "email"],
    // Reads everything, still writes only its own files. A restricted scope: the owner's client needs Google's verification.
    full: [`${DRIVE}drive.file`, `${DRIVE}drive.readonly`, "openid", "email"],
  },
  params: { access_type: "offline", prompt: "consent" },
  required: (access) => (access === "full" ? [`${DRIVE}drive.file`, `${DRIVE}drive.readonly`] : [`${DRIVE}drive.file`]),
  identify: (t) => {
    const email = idTokenClaims(t).email;
    return typeof email === "string" ? { accountEmail: email } : {};
  },
};

export const OAUTH_PROVIDERS: Record<string, OAuthProvider> = { [googleDrive.id]: googleDrive };

export function oauthProvider(id: string): OAuthProvider | null {
  return Object.hasOwn(OAUTH_PROVIDERS, id) ? OAUTH_PROVIDERS[id]! : null;
}

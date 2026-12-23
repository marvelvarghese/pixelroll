// Auth contract types for the identity-worker API surface.

export interface LoginStartRequest {
  email: string;
}

export type DeviceKind = "android" | "ios" | "other";

/** A phone, as it names itself; people see the name in their list. */
export interface NewDevice {
  name: string;
  kind: DeviceKind;
}

export interface LoginCompleteRequest {
  challengeId: string;
  code: string;
  /** An app's: the answer is `DeviceSignIn`, whose session lasts an hour and is renewed. Left out: a session of 30 days. */
  device?: NewDevice;
}

/**
 * What a phone holds. `token` is a session as any other, for an hour.
 * `renewalToken` gets the next pair, at POST /v1/auth/devices:renew
 * {renewalToken}, and is replaced each time: the one before is good until the
 * new one is used, and never after. If it comes back then, the device is ended.
 * A device that is not renewed for 60 days ends.
 */
export interface DeviceTokens {
  token: string;
  tokenType: "bearer";
  expiresAt: string;
  renewalToken: string;
  deviceId: string;
}
export interface DeviceSignIn extends DeviceTokens {
  user: AuthUser;
}

/**
 * POST /v1/auth/app:exchange. The app opened GET /v1/auth/oauth/{provider}/start
 * ?client=&code_challenge=&code_challenge_method=S256&app_state= in the phone's
 * browser, and was returned to its own address with `code` and `state`. The
 * answer is a `DeviceSignIn`. A code works once, for a minute.
 */
export interface AppExchangeRequest {
  client: string;
  code: string;
  /** What `code_challenge` is the SHA-256 of (RFC 7636). */
  verifier: string;
  device: NewDevice;
}

/** GET /v1/auth/devices. DELETE /v1/auth/devices/{id} ends one; its requests are refused within half a minute. */
export interface SignedInDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  /** The one that asks. */
  current: boolean;
  createdAt: string;
  lastUsedAt: string;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string | null;
  /**
   * Slug of the org the user last worked in — a cross-device default-landing
   * hint. Optional: only the profile/session read populates it.
   */
  lastOrgSlug?: string | null;
}

export interface LoginStartResponse {
  challengeId: string;
  expiresAt: string;
  delivery: {
    mode: "local_debug" | "email";
    emailHint: string;
    code?: string;
  };
}

export interface LoginCompleteResponse {
  token: string;
  tokenType: "bearer";
  expiresAt: string;
  user: AuthUser;
}

export interface SessionResponse {
  session: {
    id: string;
    expiresAt: string;
    createdAt: string;
  };
  user: AuthUser;
}

export interface LogoutResponse {
  success: true;
}

// Actor context returned by bearer resolution.
// Backward-compatible: user-session flows return actorType "user";
// API-key flows return actorType "service_principal".
export interface ActorContext {
  actorType: "user" | "service_principal";
  actorId: string;
  orgId?: string;
  projectId?: string | null;
  displayName?: string | null;
  email?: string | null;
}

// Extended session response with optional actor context.
// When `actor` is absent, the caller should infer actorType "user"
// from the existing `user` field for backward compatibility.
export interface BearerResolutionResponse {
  actor: ActorContext;
  session?: {
    id: string;
    expiresAt: string;
    createdAt: string;
  };
  user?: AuthUser;
}

// OAuth sign-in contracts.
//
// The `start` and `callback` routes are browser-redirect flows (not JSON
// endpoints), so they have no request/response body contract. The only JSON
// surface is the provider list, which lets the console render a sign-in button
// only for providers that are fully configured server-side.

export interface OAuthProviderInfo {
  /** Stable provider id used in the route path, e.g. "github". */
  id: string;
  /** Human-readable label for the sign-in button, e.g. "GitHub". */
  displayName: string;
}

export interface OAuthProvidersResponse {
  providers: OAuthProviderInfo[];
}

// Profile route contracts (self-scoped, user-session only)

export interface ProfileResponse {
  user: AuthUser;
}

export interface UpdateProfileRequest {
  /** Omit to leave unchanged (partial update). */
  displayName?: string | null;
  /** Omit to leave unchanged (partial update). */
  lastOrgSlug?: string | null;
}

export interface ApiSuccessEnvelope<T> {
  data: T;
  meta: {
    requestId: string;
    cursor: string | null;
  };
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    requestId: string;
  };
}

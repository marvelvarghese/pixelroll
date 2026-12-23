import type { DeviceKind, DeviceRepository, IdentityRepository } from "@saas/db/identity";
import { hashSha256 } from "../crypto.js";
import { buildRenewalToken, buildSessionToken, devicePublicId, generateFamily, generateSecurityEventId, generateSessionId, generateTokenSecret, parseRenewalToken } from "../ids.js";
import type { Open, RequestContext } from "./auth.js";

// Phones that stay signed in (specs/epics/pixelroll-mobile-app/sign-in-and-accounts.md §2).

const HOUR = 3_600_000;
export const ACCESS_TTL_MS = HOUR;
export const IDLE_MS = 60 * 24 * HOUR;
/** What a phone had before a renewal goes on for so long: requests under way end well. */
const OTHERS_MS = 60_000;

export interface DeviceInput {
  name: string;
  kind: DeviceKind;
}
export interface DeviceTokens {
  token: string;
  expiresAt: Date;
  renewalToken: string;
  deviceId: string;
}

/** What a request says of its device, or null when that is not one. */
export function deviceInput(v: unknown): DeviceInput | null {
  if (!v || typeof v !== "object") return null;
  const { name, kind } = v as Record<string, unknown>;
  const clean = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) : "";
  return clean && (kind === "android" || kind === "ios" || kind === "other") ? { name: clean, kind } : null;
}

export function createDeviceService(deps: { devices: DeviceRepository; repo: IdentityRepository; now: () => Date; ctx?: RequestContext }) {
  const { devices, repo, now, ctx } = deps;
  const note = (eventType: string, userId: string, deviceId: string, metadata: Record<string, unknown> = {}, outcome = "success") =>
    repo.recordSecurityEvent({ id: generateSecurityEventId(), requestId: ctx?.requestId ?? null, ip: ctx?.ip ?? null, userAgent: ctx?.userAgent ?? null, occurredAt: now(), eventType, outcome, userId, metadata: { ...metadata, deviceId: devicePublicId(deviceId) } });

  async function session(userId: string, deviceId: string): Promise<{ token: string; expiresAt: Date }> {
    const [id, secret, at] = [generateSessionId(), generateTokenSecret(), now()];
    const expiresAt = new Date(at.getTime() + ACCESS_TTL_MS);
    await devices.createSession({ id, userId, tokenHash: await hashSha256(secret), deviceId, now: at, expiresAt, othersEnd: new Date(at.getTime() + OTHERS_MS) });
    return { token: buildSessionToken(id, secret), expiresAt };
  }

  async function add(userId: string, identityId: string | null, input: DeviceInput, how: string, id: string = crypto.randomUUID()): Promise<DeviceTokens> {
    const [family, secret] = [generateFamily(), generateTokenSecret()];
    await devices.create({ id, userId, identityId, ...input, familyHash: await hashSha256(family), renewalHash: await hashSha256(secret), now: now() });
    const s = await session(userId, id);
    await note("device.added", userId, id, { name: input.name, kind: input.kind, method: how });
    return { ...s, renewalToken: buildRenewalToken(id, family, secret), deviceId: devicePublicId(id) };
  }

  async function end(id: string, userId: string, why: "signed_out" | "ended" | "copied"): Promise<boolean> {
    const ended = await devices.end(id, userId, why, now());
    if (ended) await note("device.ended", userId, id, { why }, why === "copied" ? "failure" : "success");
    return ended;
  }

  return {
    end,
    list: (userId: string) => devices.list(userId, new Date(now().getTime() - IDLE_MS)),
    ofSession: (sessionId: string) => devices.ofSession(sessionId),

    /** In place of a browser's session, for `completeLogin`. */
    open: (input: DeviceInput): Open<DeviceTokens> => (user, how) => add(user.id, how.identityId, input, how.provider ?? how.method),

    /** New tokens for a renewal token; null when it is good for none. */
    async renew(token: string): Promise<DeviceTokens | null> {
      const t = parseRenewalToken(token);
      if (!t) return null;
      const [familyHash, presented, secret, at] = [await hashSha256(t.family), await hashSha256(t.secret), generateTokenSecret(), now()];
      const d = await devices.renew({ id: t.deviceId, familyHash, presented, next: await hashSha256(secret), now: at, idleSince: new Date(at.getTime() - IDLE_MS) });
      if (d) return { ...(await session(d.userId, d.id)), renewalToken: buildRenewalToken(d.id, t.family, secret), deviceId: devicePublicId(d.id) };
      // It was this phone's once and is over: two have it. Nobody can say which is the phone.
      const was = await devices.wasIts(t.deviceId, familyHash, presented);
      if (was) await end(t.deviceId, was.userId, "copied");
      return null;
    },

    /** An app's code for a phone's tokens; null when it is good for none. */
    async exchange(x: { client: string; code: string; verifier: string }, input: DeviceInput): Promise<(DeviceTokens & { userId: string }) | null> {
      const [codeHash, challenge, deviceId] = [await hashSha256(x.code), await s256(x.verifier), crypto.randomUUID()];
      const used = await devices.useCode({ codeHash, client: x.client, challenge, deviceId, now: now() });
      if (used) return { ...(await add(used.userId, used.identityId, input, "app_code", deviceId)), userId: used.userId };
      // A second time, with the right secret: what the first gave is in doubt (RFC 6749 §4.1.2).
      const before = await devices.usedFor({ codeHash, client: x.client, challenge });
      if (before) await end(before.deviceId, before.userId, "copied");
      return null;
    },

    /** In place of a browser's session, for `loginWithOAuth`: a code for the app that asked. */
    openCode: (client: string, challenge: string): Open<{ code: string }> => async (user, how) => {
      const [code, at] = [generateTokenSecret(), now()];
      await devices.createCode({ codeHash: await hashSha256(code), client, challenge, userId: user.id, identityId: how.identityId, now: at, expiresAt: new Date(at.getTime() + 60_000) });
      return { code };
    },
  };
}

/** PKCE's S256, in base64url. */
export async function s256(verifier: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...d)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

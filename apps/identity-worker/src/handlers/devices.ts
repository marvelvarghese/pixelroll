import { createSqlExecutor } from "@saas/db/d1";
import { createDeviceRepository, createIdentityRepository } from "@saas/db/identity";
import type { Env } from "../env.js";
import { errorResponse, extractBearerToken, successResponse, validationError } from "../http.js";
import { devicePublicId, parseDevicePublicId, parseSessionToken, parseUserPublicId, userPublicId } from "../ids.js";
import { appReturn } from "../oauth/config.js";
import { extractRequestContext } from "../request-context.js";
import { createAuthService } from "../services/auth.js";
import { createDeviceService, deviceInput, type DeviceTokens } from "../services/devices.js";

// Phones that stay signed in (PXN-3):
//   POST   /v1/auth/devices:renew   {renewalToken}: new tokens for it
//   GET    /v1/auth/devices         mine
//   DELETE /v1/auth/devices/{dev}   ends one, wherever it is
//   POST   /v1/auth/app:exchange    {client, code, verifier, device}: an app's code for tokens
// Every answer with a token in it is `no-store`, so the edge keeps none for a replay.

export const DEVICE_RE = /^\/v1\/auth\/devices\/([^/]+)$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

export const tokens = (t: DeviceTokens) => ({ token: t.token, tokenType: "bearer" as const, expiresAt: t.expiresAt.toISOString(), renewalToken: t.renewalToken, deviceId: t.deviceId });
export function noStore(res: Response): Response {
  res.headers.set("cache-control", "no-store");
  return res;
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
  const b: unknown = await request.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
}

export async function handleDevices(request: Request, env: Env, requestId: string): Promise<Response> {
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const path = new URL(request.url).pathname;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createIdentityRepository(executor);
    const now = () => new Date();
    const ctx = extractRequestContext(request, requestId);
    const service = createDeviceService({ devices: createDeviceRepository(executor), repo, now, ctx });

    if (path === "/v1/auth/devices:renew") {
      const token = (await bodyOf(request))?.renewalToken;
      if (typeof token !== "string") return validationError(requestId, { renewalToken: ["renewalToken is required"] });
      const t = await service.renew(token);
      // One answer for every reason: which it was is for Security activity.
      return t ? noStore(successResponse(tokens(t), requestId)) : errorResponse("unauthenticated", "Sign in again", 401, requestId);
    }

    if (path === "/v1/auth/app:exchange") {
      const b = await bodyOf(request);
      const device = deviceInput(b?.device);
      const errors: Record<string, string[]> = {};
      if (typeof b?.client !== "string" || !appReturn(env, b.client)) errors.client = ["Not an app that may sign in here"];
      if (typeof b?.code !== "string" || !b.code) errors.code = ["code is required"];
      if (typeof b?.verifier !== "string" || !VERIFIER_RE.test(b.verifier)) errors.verifier = ["43 to 128 letters, digits, or . _ ~ -"];
      if (!device) errors.device = ["A name, and a kind: android, ios or other"];
      if (Object.keys(errors).length || !device) return validationError(requestId, errors);
      const t = await service.exchange({ client: b!.client as string, code: b!.code as string, verifier: b!.verifier as string }, device);
      if (!t) return errorResponse("unauthenticated", "That code is no longer good. Sign in again.", 401, requestId);
      const user = await repo.getUserById(t.userId);
      if (!user.ok) return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
      return noStore(successResponse({ ...tokens(t), user: { id: userPublicId(user.value.id), email: user.value.email, displayName: user.value.displayName } }, requestId));
    }

    const bearer = extractBearerToken(request);
    const who = bearer ? await createAuthService({ repo, now, ctx }).getSession(bearer) : null;
    if (!bearer || !who || "error" in who) return errorResponse("unauthenticated", "Sign in again", 401, requestId);
    const userId = parseUserPublicId(who.user.id)!;

    if (path === "/v1/auth/devices") {
      const [all, mine] = [await service.list(userId), await service.ofSession(parseSessionToken(bearer)!.sessionId)];
      return successResponse(all.map((d) => ({ id: devicePublicId(d.id), name: d.name, kind: d.kind, current: d.id === mine, createdAt: d.createdAt.toISOString(), lastUsedAt: d.lastUsedAt.toISOString() })), requestId);
    }

    const id = parseDevicePublicId(DEVICE_RE.exec(path)?.[1] ?? "");
    // Somebody else's is as unknown as none.
    if (!id || !(await service.end(id, userId, "ended"))) return errorResponse("not_found", "There is no such device", 404, requestId);
    return successResponse({ id: devicePublicId(id), ended: true }, requestId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    await executor.dispose();
  }
}

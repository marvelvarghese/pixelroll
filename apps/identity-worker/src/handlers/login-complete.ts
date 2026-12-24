import type { Env } from "../env.js";
import { createSqlExecutor } from "@saas/db/d1";
import { createDeviceRepository, createIdentityRepository } from "@saas/db/identity";
import { createAuthService, type CompleteLoginError, type CompleteLoginResult, type OpenedSession } from "../services/auth.js";
import { createDeviceService, deviceInput, type DeviceTokens } from "../services/devices.js";
import { noStore, tokens } from "./devices.js";
import { successResponse, errorResponse, validationError } from "../http.js";
import { extractRequestContext } from "../request-context.js";
import { ensurePersonalOrg } from "../solo-mode.js";

const CODE_RE = /^\d{6}$/;
const isDevice = (s: OpenedSession | DeviceTokens): s is DeviceTokens => "renewalToken" in s;

export async function handleLoginComplete(request: Request, env: Env, requestId: string): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  }

  if (!body || typeof body !== "object") {
    return validationError(requestId, { body: ["Request body must be a JSON object"] });
  }

  const { challengeId, code, device } = body as { challengeId?: unknown; code?: unknown; device?: unknown };
  const errors: Record<string, string[]> = {};

  if (typeof challengeId !== "string" || !challengeId.trim()) {
    errors["challengeId"] = ["challengeId is required"];
  }
  if (typeof code !== "string" || !CODE_RE.test(code)) {
    errors["code"] = ["A valid 6-digit code is required"];
  }

  // A phone says so, and gets tokens it can renew in place of a session of 30 days.
  const phone = device === undefined ? null : deviceInput(device);
  if (device !== undefined && !phone) errors["device"] = ["A name, and a kind: android, ios or other"];

  if (Object.keys(errors).length > 0) {
    return validationError(requestId, errors);
  }

  if (!env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createIdentityRepository(executor);
    const ctx = extractRequestContext(request, requestId);
    const auth = createAuthService({ repo, now: () => new Date(), ctx });
    const devices = createDeviceService({ devices: createDeviceRepository(executor), repo, now: () => new Date(), ctx });
    const result: ((OpenedSession | DeviceTokens) & { user: CompleteLoginResult["user"] }) | CompleteLoginError = phone
      ? await auth.completeLogin(challengeId as string, code as string, devices.open(phone))
      : await auth.completeLogin(challengeId as string, code as string);

    if ("error" in result) {
      const statusMap: Record<string, number> = {
        not_found: 404,
        precondition_failed: 422,
        account_closed: 403,
        internal_error: 500,
      };
      return errorResponse(result.error, result.message, statusMap[result.error] ?? 500, requestId);
    }

    // M0 / Solo profile: ensure the user's one invisible personal workspace
    // exists before the console loads. No-op (and zero latency) off the profile.
    await ensurePersonalOrg(env, requestId, result.user);

    const session = isDevice(result) ? tokens(result) : { token: result.token, tokenType: "bearer" as const, expiresAt: result.expiresAt.toISOString() };
    return noStore(successResponse({ ...session, user: result.user }, requestId, 200));
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    await executor.dispose();
  }
}

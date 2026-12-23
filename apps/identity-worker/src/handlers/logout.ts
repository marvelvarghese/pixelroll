import type { Env } from "../env.js";
import { createSqlExecutor } from "@saas/db/d1";
import { createDeviceRepository, createIdentityRepository } from "@saas/db/identity";
import { parseSessionToken, parseUserPublicId } from "../ids.js";
import { createAuthService } from "../services/auth.js";
import { createDeviceService } from "../services/devices.js";
import { successResponse, errorResponse, extractBearerToken } from "../http.js";
import { extractRequestContext } from "../request-context.js";

export async function handleLogout(request: Request, env: Env, requestId: string): Promise<Response> {
  const token = extractBearerToken(request);
  if (!token) {
    return errorResponse("unauthenticated", "Missing or invalid Authorization header", 401, requestId);
  }

  if (!env.PLATFORM_DB) {
    return errorResponse("internal_error", "Database not configured", 503, requestId);
  }

  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createIdentityRepository(executor);
    const ctx = extractRequestContext(request, requestId);
    const auth = createAuthService({ repo, now: () => new Date(), ctx });
    // A phone that signs out is gone as a whole: its renewal token too.
    const who = await auth.getSession(token);
    const result = await auth.logout(token);

    if ("error" in result) {
      const status = result.error === "internal_error" ? 500 : 401;
      return errorResponse(result.error, result.message, status, requestId);
    }

    const session = parseSessionToken(token);
    if (session && !("error" in who)) {
      const devices = createDeviceService({ devices: createDeviceRepository(executor), repo, now: () => new Date(), ctx });
      const id = await devices.ofSession(session.sessionId);
      if (id) await devices.end(id, parseUserPublicId(who.user.id)!, "signed_out");
    }

    return successResponse({ success: true }, requestId, 200);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    await executor.dispose();
  }
}

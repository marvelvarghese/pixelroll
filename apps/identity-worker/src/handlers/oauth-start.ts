import type { Env } from "../env.js";
import { errorResponse, validationError } from "../http.js";
import { buildStateCookie } from "../oauth/cookies.js";
import {
  STATE_TTL_MS,
  appReturn,
  buildProviderRedirectUri,
  getStateSecret,
  isAllowedReturnTo,
  isLocalEnv,
} from "../oauth/config.js";
import { getConfiguredProvider } from "../oauth/providers.js";
import { generateStateNonce, signState } from "../oauth/state.js";

const START_RE = /^\/v1\/auth\/oauth\/([^/]+)\/start$/;

/**
 * GET /v1/auth/oauth/{provider}/start?return_to={consoleCallbackUrl}
 *
 * Begins an OAuth login: validates the return target, mints a signed `state`
 * + matching state cookie, and 302s the browser to the provider's authorize
 * endpoint. This is a top-level browser navigation, not an XHR call.
 */
export async function handleOAuthStart(request: Request, env: Env, requestId: string): Promise<Response> {
  const url = new URL(request.url);
  const providerId = START_RE.exec(url.pathname)?.[1];
  if (!providerId) {
    return errorResponse("not_found", "Unknown OAuth provider", 404, requestId);
  }

  const cfg = getConfiguredProvider(env, providerId);
  const stateSecret = getStateSecret(env);
  const redirectUri = buildProviderRedirectUri(env, providerId);
  if (!cfg || !stateSecret || !redirectUri) {
    return errorResponse("unsupported", `OAuth provider '${providerId}' is not configured`, 400, requestId);
  }

  // An app says which it is, and is returned to the one address set for it: it
  // gives no address, and gets a code that only its own secret opens (PXN-3).
  const client = url.searchParams.get("client");
  let app: { c: string; h: string; s: string } | undefined;
  let returnTo = url.searchParams.get("return_to");
  if (client !== null) {
    const [h, s] = [url.searchParams.get("code_challenge") ?? "", url.searchParams.get("app_state") ?? ""];
    const errors: Record<string, string[]> = {};
    if (returnTo !== null) errors.return_to = ["An app is returned to the address set for it"];
    returnTo = appReturn(env, client);
    if (!returnTo) errors.client = ["Not an app that may sign in here"];
    if (url.searchParams.get("code_challenge_method") !== "S256") errors.code_challenge_method = ["S256 is required"];
    if (!/^[A-Za-z0-9_-]{43}$/.test(h)) errors.code_challenge = ["A SHA-256 in base64url is required"];
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(s)) errors.app_state = ["16 to 128 letters, digits, _ or -"];
    if (Object.keys(errors).length || !returnTo) return validationError(requestId, errors);
    app = { c: client, h, s };
  } else if (!returnTo || !isAllowedReturnTo(returnTo, env)) {
    return validationError(requestId, { return_to: ["A valid, allow-listed return_to is required"] });
  }

  const nonce = generateStateNonce();
  const state = await signState(
    { n: nonce, p: providerId, r: returnTo, exp: Date.now() + STATE_TTL_MS, ...(app ? { a: app } : {}) },
    stateSecret,
  );
  const authorizeUrl = cfg.provider.buildAuthorizeUrl({ clientId: cfg.clientId, redirectUri, state });

  const headers = new Headers();
  headers.set("location", authorizeUrl);
  headers.set("cache-control", "no-store");
  headers.append(
    "set-cookie",
    buildStateCookie(nonce, { secure: !isLocalEnv(env), maxAgeSeconds: STATE_TTL_MS / 1000 }),
  );
  return new Response(null, { status: 302, headers });
}

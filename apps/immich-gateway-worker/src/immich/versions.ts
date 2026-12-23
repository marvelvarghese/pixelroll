import type { Env } from "../env.js";
import { ImmichError } from "./http.js";

// The release a virtual server speaks for, and what an app of another major is
// told (PXK-13). An app says which it is in its User-Agent; browsers, scripts
// and other clients say nothing, and are not asked.
//
// What the app shows of an answer decides what it is (v4.0.1): on its sign-in
// page only its own warning, which comes when the server's major is behind its
// own by two, or ahead; elsewhere the message of a 400. A 401 would sign it out
// and empty it. Its backups go on: phones update their apps by night, and
// photos that are silently no longer copied are worse than screens that say why.

export const PINNED = { major: 4, minor: 0, patch: 1, featureLevel: 5 };

const APP_RE = /^immich[-_](?:android|ios|unknown)[/_](\d{1,4})(?:\.|$)/i;

/** The app's major when it is one this server does not speak with; null for every other client. */
function otherMajor(request: Request, env: Env): number | null {
  const m = APP_RE.exec(request.headers.get("user-agent") ?? "");
  const major = m ? Number(m[1]) : PINNED.major;
  // Another one is let in once it has been tried (the upgrade playbook).
  return major === PINNED.major || (env.ALSO_APP_MAJORS ?? "").split(",").some((x) => x.trim() === String(major)) ? null : major;
}

/** The version as this client is to see it. */
export function versionFor(request: Request, env: Env) {
  const app = otherMajor(request, env);
  const said = { major: PINNED.major, minor: PINNED.minor, patch: PINNED.patch, prerelease: null, featureLevel: PINNED.featureLevel };
  return app !== null && app > PINNED.major ? { ...said, major: Math.min(PINNED.major, app - 2) } : said;
}

/** What an app of another major can still do: find the server, keep its session, and back up. */
const ALWAYS = new Set([
  "GET /server/ping", "GET /server/version", "GET /server/features", "GET /server/config", "GET /server/about", "GET /server/media-types", "GET /public/config",
  "POST /auth/validateToken", "GET /auth/status", "POST /auth/logout", "GET /users/me", "POST /assets", "POST /assets/bulk-upload-check",
]);
/** Resumable uploads (PXU). */
const UPLOADS_RE = /^[A-Z]+ \/uploads?(\/|$)/;

export function askForVersion(request: Request, env: Env, operation: string): void {
  const app = otherMajor(request, env);
  if (app === null || ALWAYS.has(operation) || UPLOADS_RE.test(operation)) return;
  throw new ImmichError(
    400,
    app > PINNED.major
      ? `This Immich app is version ${app}, and PixelRoll works with version ${PINNED.major} for now. Backups still work, and you can see your photos in PixelRoll on the web.`
      : `This Immich app is version ${app}. Update it to version ${PINNED.major} to use it with PixelRoll. Backups still work.`,
  );
}

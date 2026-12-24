import type { DeleteAccountResponse, DeletionCode, DeletionFiles, DeletionPreview } from "@saas/contracts/deletion";
import { createSqlExecutor } from "@saas/db/d1";
import { closeAccount, workspacesOf } from "@saas/db/erasure";
import { createIdentityRepository } from "@saas/db/identity";
import { buildIdempotencyKey, enqueueNotification } from "@saas/notifications-client";
import type { Env } from "../env.js";
import { errorResponse, extractBearerToken, notFound, successResponse, validationError } from "../http.js";
import { orgPublicId, parseChallengePublicId, parseUserPublicId } from "../ids.js";
import { extractRequestContext } from "../request-context.js";
import { createAuthService } from "../services/auth.js";
import { deletionFor, deletionOn, filesOf, runDeletions, undoDays } from "../services/deletion.js";
import { noStore } from "./devices.js";

// Deleting one's own account (PXN-2):
//   GET  /v1/auth/account/deletion         what would go, and what has to be handed over first
//   POST /v1/auth/account/deletion:code    a code by mail, which is good for this alone
//   POST /v1/auth/account/deletion         {confirm, challengeId, code, files}: closes it, now
//
// Being signed in is not enough: a phone left on a table is that too. Where it
// is not turned on (`ACCOUNT_DELETION`), there is no such route; nor, where codes
// are given to whoever asks, for anybody but test addresses (`deletionFor`).

export const DELETION_PATH = "/v1/auth/account/deletion";
export const DELETION_CODE_PATH = `${DELETION_PATH}:code`;
/** After the answer: what a request may go on doing for a while. */
const AT_ONCE_MS = 20_000;

export async function handleDeletion(request: Request, env: Env, requestId: string, wait?: (work: Promise<unknown>) => void): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (!deletionOn(env)) return notFound(requestId, path);
  if (!env.PLATFORM_DB) return errorResponse("internal_error", "Database not configured", 503, requestId);
  const db = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createIdentityRepository(db);
    const auth = createAuthService({ repo, now: () => new Date(), ctx: extractRequestContext(request, requestId) });
    const bearer = extractBearerToken(request);
    const who = bearer ? await auth.getSession(bearer) : null;
    if (!who || "error" in who) return errorResponse("unauthenticated", "Sign in again", 401, requestId);
    if (!deletionFor(env, who.user.email)) return notFound(requestId, path);
    const userId = parseUserPublicId(who.user.id)!;

    if (path === DELETION_CODE_PATH) {
      const c = await auth.startDeletion(userId);
      if ("error" in c) return errorResponse(c.error, c.message, 500, requestId);
      const debug = env.DEBUG_DELIVERY === "true";
      if (!debug) {
        const sent = await enqueueNotification(
          env,
          { internalActor: "identity-worker", actorSubjectType: "system", actorSubjectId: "identity-worker", requestId },
          {
            orgId: "00000000-0000-0000-0000-000000000000",
            category: "security",
            templateKey: "account.deletion_code",
            templateData: { code: c.rawCode, expiresAt: c.expiresAt.toISOString() },
            recipient: { channel: "email", address: who.user.email.toLowerCase() },
            idempotencyKey: buildIdempotencyKey("account.deletion_code", c.challengeId),
            correlationId: requestId,
          },
        );
        if (!sent.ok) return errorResponse("mail_failed", "The code could not be sent. Try again.", 502, requestId);
      }
      return noStore(successResponse({ challengeId: c.challengeId, expiresAt: c.expiresAt.toISOString(), emailHint: c.emailHint, ...(debug ? { code: c.rawCode } : {}) } satisfies DeletionCode, requestId));
    }

    if (request.method === "GET") {
      const mine = await workspacesOf(db, userId);
      const files = await filesOf(env, mine.filter((w) => w.what === "ends").map((w) => w.id), requestId);
      const workspaces = mine.map((w) => ({ id: orgPublicId(w.id), slug: w.slug, name: w.name, people: w.people, what: w.what }));
      return noStore(successResponse({ email: who.user.email, workspaces, undoDays: undoDays(env), storage: files?.storage ?? null, encryptedLibraries: files?.encryptedLibraries ?? 0 } satisfies DeletionPreview, requestId));
    }

    const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const errors: Record<string, string[]> = {};
    if (typeof b?.confirm !== "string" || b.confirm.trim().toLowerCase() !== who.user.email.toLowerCase()) errors.confirm = ["Type the address of this account"];
    // Said in words, never taken for granted either way.
    if (b?.files !== "keep" && b?.files !== "delete") errors.files = ["keep or delete"];
    if (typeof b?.challengeId !== "string" || !parseChallengePublicId(b.challengeId)) errors.challengeId = ["Ask for a code first"];
    if (typeof b?.code !== "string" || !/^\d{6}$/.test(b.code.trim())) errors.code = ["Six digits"];
    if (Object.keys(errors).length) return validationError(requestId, errors);
    const over = (await workspacesOf(db, userId)).filter((w) => w.what === "hand_over");
    const handOver = () => errorResponse("workspace_needs_owner", "Give each workspace that others are in another owner first", 409, requestId, { workspaces: over.map((w) => orgPublicId(w.id)) });
    // Before the code is used up.
    if (over.length) return handOver();
    if (!(await auth.proveDeletion(userId, b!.challengeId as string, (b!.code as string).trim()))) return errorResponse("code_wrong", "That code is not right, or no longer good", 422, requestId);

    // Once more, by the address as it is now: after this it is done.
    const user = await repo.getUserById(userId);
    if (!user.ok || !deletionFor(env, user.value.email)) return notFound(requestId, path);
    const now = new Date();
    const id = crypto.randomUUID();
    if (!(await closeAccount(db, { id, userId, files: b!.files as DeletionFiles, now, undoDays: undoDays(env) }))) {
      // Somebody came into a workspace a moment ago, or it was closed from elsewhere.
      over.push(...(await workspacesOf(db, userId)).filter((w) => w.what === "hand_over"));
      return over.length ? handOver() : errorResponse("account_closed", "This account is closed already", 409, requestId);
    }
    wait?.(runDeletions(env, AT_ONCE_MS, id));
    return noStore(successResponse({ startsAt: new Date(now.getTime() + undoDays(env) * 86_400_000).toISOString() } satisfies DeleteAccountResponse, requestId));
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  } finally {
    await db.dispose();
  }
}

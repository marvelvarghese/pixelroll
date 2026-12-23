import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { controlScope } from "@saas/photos-db";
import { audit } from "../events.js";
import { endSessions, startSession, type AppUser } from "./auth.js";
import { sessionOf, signedIn } from "./groups.js";
import { ImmichError } from "./http.js";
import { on, type ServerRequest } from "./surface.js";

// The devices a person has signed in on this server (PXK-2), as the app's
// settings show them.

interface Row {
  id: string;
  device_type: string | null;
  last_seen_at: number;
  created_at: number;
  os: string | null;
  app_version: string | null;
  expires_at: number | null;
  resync: number;
}

async function devices(r: ServerRequest, u: AppUser, id?: string): Promise<Row[]> {
  const c = controlScope(r.env, r.ctx);
  const whose = { server_id: r.server.id, user_id: u.userId };
  const [sessions, more] = await Promise.all([
    c.select<Omit<Row, "os" | "app_version" | "expires_at" | "resync">>("immich_session", { ...whose, ...(id ? { id } : {}) }, { orderBy: [["last_seen_at", "desc"], ["id", "desc"]] }),
    c.select<Pick<Row, "os" | "app_version" | "expires_at" | "resync"> & { session_id: string }>("immich_session_device", { ...whose, ...(id ? { session_id: id } : {}) }),
  ]);
  const about = new Map(more.map((m) => [m.session_id, m]));
  return sessions.map((s) => ({ os: null, app_version: null, expires_at: null, resync: 0, ...about.get(s.id), ...s })).filter((s) => s.expires_at === null || s.expires_at > Date.now());
}

const wire = (s: Row, u: AppUser) => ({
  id: toImmichId(s.id), createdAt: new Date(s.created_at).toISOString(), updatedAt: new Date(s.last_seen_at).toISOString(), current: s.id === u.sessionId, deviceType: s.device_type ?? "", deviceOS: s.os ?? "",
  appVersion: s.app_version, isPendingSyncReset: s.resync === 1, ...(s.expires_at === null ? {} : { expiresAt: new Date(s.expires_at).toISOString() }),
});

const revoked = (r: ServerRequest, u: AppUser, payload: Record<string, unknown>) =>
  audit(r.env, r.ctx, "immich.session.revoked", r.server, `Signed a device out of the Immich server “${r.server.name}”`, { actorId: u.userId, requestId: `ims_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`, payload });

on("GET", "/sessions", signedIn(async (r, u) => (await devices(r, u)).map((s) => wire(s, u))));

on(
  "POST",
  "/sessions",
  signedIn(async (r, u) => {
    const parentId = sessionOf(u);
    const b = ((await r.request.json().catch(() => null)) ?? {}) as { duration?: unknown; deviceType?: unknown; deviceOS?: unknown };
    if (b.duration !== undefined && !(Number.isInteger(b.duration) && (b.duration as number) >= 1)) throw new ImmichError(400, "duration: whole seconds, 1 or more");
    const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 100) : "");
    const s = await startSession(r.env, r.ctx, r.server, u, { type: text(b.deviceType), os: text(b.deviceOS), appVersion: null }, { parentId, expiresAt: b.duration === undefined ? null : Date.now() + (b.duration as number) * 1000 });
    return { ...wire((await devices(r, u, s.id))[0]!, u), current: false, token: s.token };
  }),
);

on(
  "DELETE",
  "/sessions",
  signedIn(async (r, u) => {
    const n = await endSessions(r.env, r.ctx, { server_id: r.server.id, user_id: u.userId }, u.sessionId);
    if (n) await revoked(r, u, { sessions: n });
  }),
);

/** One of a person's own devices. */
async function own(r: ServerRequest, u: AppUser, permission: string): Promise<Row> {
  const id = fromImmichId(r.params.id!, "iss");
  const [s] = id ? await devices(r, u, id) : [];
  if (!s) throw new ImmichError(400, `Not found or no ${permission} access`);
  return s;
}

on(
  "PATCH",
  "/sessions/{id}",
  signedIn(async (r, u) => {
    const s = await own(r, u, "session.update");
    const b = ((await r.request.json().catch(() => null)) ?? {}) as { isPendingSyncReset?: unknown };
    if (typeof b.isPendingSyncReset !== "boolean") throw new ImmichError(400, "No fields to update");
    await controlScope(r.env, r.ctx).update("immich_session_device", { session_id: s.id }, { resync: b.isPendingSyncReset ? 1 : 0 });
    return wire({ ...s, resync: b.isPendingSyncReset ? 1 : 0 }, u);
  }),
);

on(
  "DELETE",
  "/sessions/{id}",
  signedIn(async (r, u) => {
    const s = await own(r, u, "authDevice.delete");
    await endSessions(r.env, r.ctx, { server_id: r.server.id, user_id: u.userId, id: s.id });
    await revoked(r, u, { sessionId: s.id });
  }),
);

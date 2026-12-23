import type { SqlExecutor } from "../d1/executor.js";

// Phones that stay signed in (PXN-3). What must not be done twice at once is one
// statement here: D1 has no interactive transactions, so reading and then
// writing would let two requests with one token both succeed.

export type DeviceKind = "android" | "ios" | "other";
export type DeviceEnd = "signed_out" | "ended" | "copied";

export interface Device {
  id: string;
  userId: string;
  name: string;
  kind: DeviceKind;
  createdAt: Date;
  lastUsedAt: Date;
}

export interface NewDevice {
  id: string;
  userId: string;
  identityId: string | null;
  name: string;
  kind: DeviceKind;
  familyHash: string;
  renewalHash: string;
  now: Date;
}

export interface AppCode {
  codeHash: string;
  client: string;
  challenge: string;
  userId: string;
  identityId: string | null;
  now: Date;
  expiresAt: Date;
}

export interface DeviceRepository {
  create(d: NewDevice): Promise<void>;
  /**
   * Takes `presented` for `next`, in one statement. Null: it is not a token of a
   * live device of a live user, used within `idleSince`.
   */
  renew(r: { id: string; familyHash: string; presented: string; next: string; now: Date; idleSince: Date }): Promise<Device | null>;
  /** Whether a token that was refused had been this live device's and is over. Not so for one that is still its own, refused because of the time or the account. */
  wasIts(id: string, familyHash: string, presented: string): Promise<{ userId: string } | null>;
  list(userId: string, idleSince: Date): Promise<Device[]>;
  /** Ends it and its sessions. False: there is no such live device of theirs. */
  end(id: string, userId: string, why: DeviceEnd, now: Date): Promise<boolean>;
  /** The device a live session is of. */
  ofSession(sessionId: string): Promise<string | null>;
  /** A session of a device. Those it had before end at `othersEnd`. */
  createSession(s: { id: string; userId: string; tokenHash: string; deviceId: string; now: Date; expiresAt: Date; othersEnd: Date }): Promise<void>;
  createCode(c: AppCode): Promise<void>;
  /** Uses a code up, in one statement. Null: there is none to use. */
  useCode(c: { codeHash: string; client: string; challenge: string; deviceId: string; now: Date }): Promise<{ userId: string; identityId: string | null } | null>;
  /** The device a code was used for already, if it was. */
  usedFor(c: { codeHash: string; client: string; challenge: string }): Promise<{ deviceId: string; userId: string } | null>;
}

const map = (r: Record<string, unknown>): Device => ({
  id: r.id as string,
  userId: r.user_id as string,
  name: r.name as string,
  kind: r.kind as DeviceKind,
  createdAt: new Date(r.created_at as string),
  lastUsedAt: new Date(r.last_used_at as string),
});

/** The user is open, and what they signed in with is still theirs. */
const LIVE_USER = `EXISTS (SELECT 1 FROM identity_users u WHERE u.id = user_id AND u.status = 'active')
  AND (identity_id IS NULL OR EXISTS (SELECT 1 FROM identity_auth_identities i WHERE i.id = identity_id AND i.user_id = identity_devices.user_id))`;

export function createDeviceRepository(db: SqlExecutor): DeviceRepository {
  return {
    async create(d) {
      await db.execute(
        `INSERT INTO identity_devices (id, user_id, identity_id, name, kind, family_hash, renewal_hash, created_at, last_used_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
        [d.id, d.userId, d.identityId, d.name, d.kind, d.familyHash, d.renewalHash, d.now.toISOString()],
      );
    },

    async renew(r) {
      // The token it is known to have: another next one, and it stays good.
      // The next one: the phone has it, so the one before is over.
      const res = await db.execute(
        `UPDATE identity_devices SET renewal_hash = $3, next_hash = $4, last_used_at = $5
         WHERE id = $1 AND family_hash = $2 AND revoked_at IS NULL AND (renewal_hash = $3 OR next_hash = $3) AND last_used_at > $6 AND ${LIVE_USER}
         RETURNING *`,
        [r.id, r.familyHash, r.presented, r.next, r.now.toISOString(), r.idleSince.toISOString()],
      );
      return res.rows[0] ? map(res.rows[0]) : null;
    },

    async wasIts(id, familyHash, presented) {
      const res = await db.execute(`SELECT user_id FROM identity_devices WHERE id = $1 AND family_hash = $2 AND revoked_at IS NULL AND renewal_hash <> $3 AND (next_hash IS NULL OR next_hash <> $3)`, [id, familyHash, presented]);
      return res.rows[0] ? { userId: res.rows[0].user_id as string } : null;
    },

    async list(userId, idleSince) {
      const res = await db.execute(`SELECT * FROM identity_devices WHERE user_id = $1 AND revoked_at IS NULL AND last_used_at > $2 ORDER BY last_used_at DESC, id`, [userId, idleSince.toISOString()]);
      return res.rows.map(map);
    },

    async end(id, userId, why, now) {
      const at = now.toISOString();
      const res = await db.execute(`UPDATE identity_devices SET revoked_at = $3, revoked_reason = $4, next_hash = NULL WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`, [id, userId, at, why]);
      // Also when it had ended before: this may be the second try of one that was cut off here.
      await db.execute(`UPDATE identity_sessions SET revoked_at = $3 WHERE device_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [id, userId, at]);
      return res.rowCount > 0;
    },

    async ofSession(sessionId) {
      const res = await db.execute(`SELECT device_id FROM identity_sessions WHERE id = $1 AND device_id IS NOT NULL`, [sessionId]);
      return (res.rows[0]?.device_id as string | undefined) ?? null;
    },

    async createSession(s) {
      await db.execute(`UPDATE identity_sessions SET expires_at = $2 WHERE device_id = $1 AND revoked_at IS NULL AND expires_at > $2`, [s.deviceId, s.othersEnd.toISOString()]);
      // Not for a device that was ended while this was on its way.
      const res = await db.execute(
        `INSERT INTO identity_sessions (id, user_id, token_hash, device_id, created_at, last_seen_at, expires_at)
         SELECT $1, $2, $3, $4, $5, $5, $6 WHERE EXISTS (SELECT 1 FROM identity_devices WHERE id = $4 AND revoked_at IS NULL) RETURNING id`,
        [s.id, s.userId, s.tokenHash, s.deviceId, s.now.toISOString(), s.expiresAt.toISOString()],
      );
      if (res.rowCount === 0) throw new Error("The device has ended");
    },

    async createCode(c) {
      // Codes are over in a minute; the day after nothing is learnt from them either.
      await db.execute(`DELETE FROM identity_app_codes WHERE expires_at < $1`, [new Date(c.now.getTime() - 86_400_000).toISOString()]);
      await db.execute(
        `INSERT INTO identity_app_codes (code_hash, client, challenge, user_id, identity_id, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [c.codeHash, c.client, c.challenge, c.userId, c.identityId, c.now.toISOString(), c.expiresAt.toISOString()],
      );
    },

    async useCode(c) {
      const res = await db.execute(
        `UPDATE identity_app_codes SET consumed_at = $4, device_id = $5 WHERE code_hash = $1 AND client = $2 AND challenge = $3 AND consumed_at IS NULL AND expires_at > $4
         AND EXISTS (SELECT 1 FROM identity_users u WHERE u.id = user_id AND u.status = 'active') RETURNING user_id, identity_id`,
        [c.codeHash, c.client, c.challenge, c.now.toISOString(), c.deviceId],
      );
      const row = res.rows[0];
      return row ? { userId: row.user_id as string, identityId: (row.identity_id as string) ?? null } : null;
    },

    async usedFor(c) {
      const res = await db.execute(`SELECT device_id, user_id FROM identity_app_codes WHERE code_hash = $1 AND client = $2 AND challenge = $3 AND consumed_at IS NOT NULL`, [c.codeHash, c.client, c.challenge]);
      const row = res.rows[0];
      return row?.device_id ? { deviceId: row.device_id as string, userId: row.user_id as string } : null;
    },
  };
}

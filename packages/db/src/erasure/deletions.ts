import { executeBatch, type SqlExecutor } from "../d1/executor.js";

// An account that is being deleted (PXN-2): closing it, and what each Worker
// may take away. A Worker that is asked to erase something reads that here, for
// itself: a wrong or repeated call then finds no row, and nothing is erased.

export type Files = "keep" | "delete";
export interface Deletion {
  id: string;
  userId: string;
  files: Files;
  state: "running" | "stuck" | "done";
  attempts: number;
  problem: string | null;
}
export interface DeletionWorkspace {
  deletionId: string;
  orgId: string;
  /** It ends with the person. Otherwise it goes on without them. */
  ends: boolean;
  files: Files;
  askedAt: string;
  filesAt: string | null;
  emptyAt: string | null;
  filesLeft: number;
  doneAt: string | null;
}
export interface WorkspaceOf {
  id: string;
  slug: string;
  name: string;
  /** Others in it. */
  people: number;
  /** `ends`: nobody else is in it. `goes_on`: others are, and one of them owns it. `hand_over`: others are, and only this person owns it, or pays for it. */
  what: "ends" | "goes_on" | "hand_over";
}

const PUBLIC = (userId: string) => `usr_${userId.replaceAll("-", "")}`;
const ME = "($1, $2)";
/** Somebody else who is in workspace `o`. */
const OTHERS = (o: string) => `SELECT 1 FROM membership_organization_members m WHERE m.org_id = ${o} AND m.status = 'active' AND m.subject_type = 'user' AND m.subject_id NOT IN ${ME}`;
const OTHER_OWNER = (o: string) =>
  `SELECT 1 FROM membership_role_assignments r JOIN membership_organization_members m ON m.org_id = r.org_id AND m.subject_id = r.subject_id AND m.status = 'active' AND m.subject_type = 'user'
   WHERE r.org_id = ${o} AND r.role = 'owner' AND r.scope_kind = 'organization' AND r.revoked_at IS NULL AND r.subject_id NOT IN ${ME}`;
const MINE = `SELECT o.id, o.slug, o.name,
    (SELECT count(*) FROM (${OTHERS("o.id")})) AS people,
    CASE
      WHEN EXISTS (${OTHERS("o.id")}) AND NOT EXISTS (${OTHER_OWNER("o.id")}) THEN 'hand_over'
      WHEN EXISTS (${OTHERS("o.id")}) THEN 'goes_on'
      WHEN EXISTS (SELECT 1 FROM membership_organizations c WHERE c.parent_org_id = o.id AND c.id <> o.id AND c.status <> 'deleted' AND EXISTS (${OTHERS("c.id")})) THEN 'hand_over'
      ELSE 'ends'
    END AS what
  FROM membership_organizations o
  WHERE o.status <> 'deleted' AND EXISTS (SELECT 1 FROM membership_organization_members n WHERE n.org_id = o.id AND n.status = 'active' AND n.subject_id IN ${ME})`;

/** This person's workspaces, and what would become of each. `userId`: as the database has it. */
export async function workspacesOf(db: SqlExecutor, userId: string): Promise<WorkspaceOf[]> {
  const r = await db.execute(`${MINE} ORDER BY o.created_at, o.id`, [userId, PUBLIC(userId)]);
  return r.rows.map((x) => ({ id: x.id as string, slug: x.slug as string, name: x.name as string, people: Number(x.people), what: x.what as WorkspaceOf["what"] }));
}

/**
 * Closes an account, all at once or not at all: nobody signs in to it, its
 * sessions, phones and API keys end, and it is in no workspace any more. False:
 * it is closed already, or a workspace has to be handed over first. That is
 * asked in the statement that begins the deletion, so nobody who comes in at the
 * same moment is overlooked.
 */
export async function closeAccount(db: SqlExecutor, v: { id: string; userId: string; files: Files; now: Date; undoDays: number }): Promise<boolean> {
  const at = v.now.toISOString();
  const after = new Date(v.now.getTime() + v.undoDays * 86_400_000).toISOString();
  const me = [v.userId, PUBLIC(v.userId)];
  const began = "EXISTS (SELECT 1 FROM identity_deletions d WHERE d.id = $3)";
  const ending = "(SELECT w.org_id FROM identity_deletion_workspaces w WHERE w.deletion_id = $3 AND w.ends = 1)";
  const q = (text: string, ...more: unknown[]) => ({ text, params: [...me, v.id, ...more] });
  const [first] = await executeBatch(db, [
    q(
      `INSERT INTO identity_deletions (id, user_id, files, asked_at, run_after, next_at)
       SELECT $3, u.id, $4, $5, $6, $6 FROM identity_users u
       WHERE u.id = $1 AND u.status = 'active' AND NOT EXISTS (SELECT 1 FROM (${MINE}) WHERE what = 'hand_over')
       RETURNING id`,
      v.files, at, after,
    ),
    q(`INSERT INTO identity_deletion_workspaces (deletion_id, org_id, ends) SELECT $3, id, what = 'ends' FROM (${MINE}) WHERE ${began}`),
    // Where they were before: what they had there stayed when they left.
    q(
      `INSERT OR IGNORE INTO identity_deletion_workspaces (deletion_id, org_id, ends)
       SELECT DISTINCT $3, m.org_id, 0 FROM membership_organization_members m JOIN membership_organizations o ON o.id = m.org_id AND o.status <> 'deleted'
       WHERE m.status = 'removed' AND m.subject_id IN ${ME} AND ${began}`,
    ),
    q(`UPDATE membership_organizations SET status = 'deleted', updated_at = $4 WHERE id IN ${ending}`, at),
    q(`UPDATE membership_organization_invitations SET status = 'revoked', revoked_at = $4 WHERE status = 'pending' AND ${began} AND (org_id IN ${ending} OR invited_by IN ${ME})`, at),
    q(`UPDATE identity_api_keys SET status = 'revoked', revoked_at = $4, updated_at = $4 WHERE status = 'active' AND ${began} AND (org_id IN ${ending} OR created_by IN ${ME})`, at),
    // In a workspace that ends there is nobody else, but there may be a program with a place of its own.
    q(`UPDATE membership_role_assignments SET revoked_at = $4 WHERE revoked_at IS NULL AND ${began} AND (subject_id IN ${ME} OR org_id IN ${ending})`, at),
    q(`UPDATE membership_organization_members SET status = 'removed', updated_at = $4 WHERE status = 'active' AND ${began} AND (subject_id IN ${ME} OR org_id IN ${ending})`, at),
    q(`UPDATE identity_login_challenges SET consumed_at = $4 WHERE consumed_at IS NULL AND ${began} AND user_id = $1`, at),
    q(`UPDATE identity_app_codes SET consumed_at = $4 WHERE consumed_at IS NULL AND ${began} AND user_id = $1`, at),
    q(`UPDATE identity_sessions SET revoked_at = $4 WHERE revoked_at IS NULL AND ${began} AND user_id = $1`, at),
    q(`UPDATE identity_devices SET revoked_at = $4, revoked_reason = 'ended' WHERE revoked_at IS NULL AND ${began} AND user_id = $1`, at),
    q(`UPDATE identity_users SET status = 'deleted', updated_at = $4 WHERE ${began} AND id = $1`, at),
  ]);
  return (first?.rowCount ?? 0) === 1;
}

const WORKSPACE = `SELECT w.*, d.files, d.asked_at FROM identity_deletion_workspaces w JOIN identity_deletions d ON d.id = w.deletion_id`;
const workspace = (r: Record<string, unknown>): DeletionWorkspace => ({
  deletionId: r.deletion_id as string, orgId: r.org_id as string, ends: Number(r.ends) === 1, files: r.files as Files, askedAt: r.asked_at as string,
  filesAt: (r.files_at as string | null) ?? null, emptyAt: (r.empty_at as string | null) ?? null, filesLeft: Number(r.files_left), doneAt: (r.done_at as string | null) ?? null,
});

/**
 * Whether this workspace may be taken apart now, asked by whoever is to do it:
 * its only person deleted their account, their time to think again is over, and
 * nobody is in it.
 */
export async function endingWorkspace(db: SqlExecutor, orgId: string, now: Date): Promise<DeletionWorkspace | null> {
  const r = await db.execute(
    `${WORKSPACE} JOIN membership_organizations o ON o.id = w.org_id
     WHERE w.org_id = $1 AND w.ends = 1 AND w.done_at IS NULL AND d.state <> 'done' AND d.run_after <= $2 AND o.status = 'deleted'
       AND NOT EXISTS (SELECT 1 FROM membership_organization_members m WHERE m.org_id = w.org_id AND m.status = 'active')`,
    [orgId, now.toISOString()],
  );
  return r.rows[0] ? workspace(r.rows[0]) : null;
}

/** The same for what one person had in a workspace that goes on. `userId`: with or without "usr_". */
export async function leavingWorkspace(db: SqlExecutor, orgId: string, userId: string, now: Date): Promise<DeletionWorkspace | null> {
  const r = await db.execute(
    `${WORKSPACE} WHERE w.org_id = $1 AND w.ends = 0 AND w.done_at IS NULL AND d.state <> 'done' AND d.run_after <= $2 AND $3 IN (d.user_id, 'usr_' || replace(d.user_id, '-', ''))
       AND NOT EXISTS (SELECT 1 FROM membership_organization_members m WHERE m.org_id = w.org_id AND m.status = 'active' AND m.subject_id IN (d.user_id, 'usr_' || replace(d.user_id, '-', '')))`,
    [orgId, now.toISOString(), userId],
  );
  return r.rows[0] ? workspace(r.rows[0]) : null;
}

/** How a workspace's part goes: only what is given is written. */
export async function noteWorkspace(db: SqlExecutor, w: Pick<DeletionWorkspace, "deletionId" | "orgId">, v: { filesAt?: Date; emptyAt?: Date; filesLeft?: number; doneAt?: Date }): Promise<void> {
  await db.execute(
    "UPDATE identity_deletion_workspaces SET files_at = coalesce($6, files_at), empty_at = coalesce(empty_at, $3), files_left = max(files_left, coalesce($4, 0)), done_at = coalesce(done_at, $5) WHERE deletion_id = $1 AND org_id = $2",
    [w.deletionId, w.orgId, v.emptyAt?.toISOString() ?? null, v.filesLeft ?? null, v.doneAt?.toISOString() ?? null, v.filesAt?.toISOString() ?? null],
  );
}

export async function workspacesOfDeletion(db: SqlExecutor, id: string): Promise<DeletionWorkspace[]> {
  return (await db.execute(`${WORKSPACE} WHERE w.deletion_id = $1 ORDER BY w.org_id`, [id])).rows.map(workspace);
}

/**
 * Takes one deletion that is due, for `leaseMs`: two runs at once get two
 * different ones. One that is stuck is still tried, once a day.
 */
export async function takeDeletion(db: SqlExecutor, now: Date, leaseMs: number, id?: string): Promise<Deletion | null> {
  const r = await db.execute(
    `UPDATE identity_deletions SET next_at = $2 WHERE id = (SELECT id FROM identity_deletions WHERE state <> 'done' AND next_at <= $1 AND run_after <= $1 AND ($3 IS NULL OR id = $3) ORDER BY next_at LIMIT 1)
       AND next_at <= $1 RETURNING *`,
    [now.toISOString(), new Date(now.getTime() + leaseMs).toISOString(), id ?? null],
  );
  const x = r.rows[0];
  return x ? { id: x.id as string, userId: x.user_id as string, files: x.files as Files, state: x.state as Deletion["state"], attempts: Number(x.attempts), problem: (x.problem as string | null) ?? null } : null;
}

export async function noteDeletion(db: SqlExecutor, id: string, v: { state: "running" | "stuck"; attempts: number; nextAt: Date; problem: string | null }): Promise<void> {
  await db.execute("UPDATE identity_deletions SET state = $2, attempts = $3, next_at = $4, problem = $5 WHERE id = $1 AND state <> 'done'", [id, v.state, v.attempts, v.nextAt.toISOString(), v.problem]);
}

/** Longer than any storage is waited for: a deletion that is not over then goes nowhere, whatever it says. */
export const LATE_DAYS = 10;

/** Deletions somebody has to look at. */
export async function stuckDeletions(db: SqlExecutor, now = new Date()): Promise<number> {
  return Number((await db.execute("SELECT count(*) AS n FROM identity_deletions WHERE state = 'stuck' OR (state = 'running' AND run_after < $1)", [new Date(now.getTime() - LATE_DAYS * 86_400_000).toISOString()])).rows[0]?.n ?? 0);
}

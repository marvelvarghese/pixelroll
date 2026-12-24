import { executeBatch, type SqlExecutor } from "../d1/executor.js";

export * from "./deletions.js";

// Deleting a person, and deleting a workspace, from the platform's database
// (PXN-2; specs/epics/pixelroll-mobile-app/sign-in-and-accounts.md §4). Every
// table is named here once, with what becomes of it. The Workers' own things
// (files, provider subscriptions, the photo databases) come before this. All of
// it may be cut off anywhere and asked again.

/** What stands where a person was. */
export const DELETED = "deleted";
const PIECE = 500;

/** A workspace's tables, children first. */
export const WORKSPACE_TABLES = [
  "events_audit_entries", "events_event_log",
  "webhooks_webhook_delivery_attempts", "webhooks_webhook_dispatch_cursor", "webhooks_webhook_subscriptions", "webhooks_webhook_endpoints",
  "notifications_notification_attempts", "notifications_notifications", "notifications_notification_preferences", "notifications_notification_suppressions",
  "metering_usage_records", "metering_usage_rollups", "metering_quota_violations", "metering_quota_definitions",
  "config_settings", "config_feature_flags", "config_secret_metadata",
  "integrations_repo_links", "integrations_inbound_deliveries", "integrations_storage_credentials", "integrations_storage_oauth_states", "integrations_storage_grants",
  "integrations_storage_connects", "integrations_ai_grants", "integrations_import_grants", "integrations_connections",
  "billing_entitlement_decision_observations", "billing_entitlements", "billing_subscriptions",
  "identity_api_keys", "identity_service_principals",
  "projects_environments", "projects_projects",
  "membership_organization_invitations", "membership_role_assignments", "membership_organization_members",
] as const;
/** Says of a workspace that it is ending, and goes with the person (`erasePerson`). */
export const UNTIL_DONE = ["identity_deletion_workspaces"] as const;
/** Of a workspace's connections, which only those name. */
const OF_CONNECTIONS = ["integrations_github_installations", "integrations_installation_tokens"] as const;
/** What the law asks to keep: that something was paid, and to whom the invoice went. Without a name or address of ours. */
export const KEPT_OF_WORKSPACE = ["billing_invoices", "billing_billing_customers"] as const;

async function clear(db: SqlExecutor, table: string, where: string, params: unknown[]): Promise<void> {
  // A piece at a time: D1 ends a statement that takes too long, and then none of it happened.
  while ((await db.execute(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${PIECE}) RETURNING 1 AS one`, params)).rowCount === PIECE);
}

/** `orgId`: as the database has it, without "org_". The workspace's own row goes last, so that a run cut off is found, and with it the note that it is done. */
export async function eraseWorkspace(db: SqlExecutor, orgId: string): Promise<void> {
  for (const t of OF_CONNECTIONS) await clear(db, t, "connection_id IN (SELECT id FROM integrations_connections WHERE org_id = $1)", [orgId]);
  for (const t of WORKSPACE_TABLES) await clear(db, t, "org_id = $1", [orgId]);
  await db.execute("UPDATE billing_billing_customers SET display_name = NULL, email = NULL, metadata = NULL WHERE org_id = $1", [orgId]);
  await db.execute("UPDATE billing_invoices SET metadata = NULL WHERE org_id = $1", [orgId]);
  // Support's own record that something was done stays; to whom does not.
  await db.execute(`UPDATE support_support_action_records SET target_org_id = '${DELETED}', reason = '${DELETED}', metadata = '{}' WHERE target_org_id = $1`, [orgId]);
  // Together: without its row nobody is told any more that it may be taken apart.
  await executeBatch(db, [
    { text: "UPDATE identity_deletion_workspaces SET done_at = $2 WHERE org_id = $1 AND ends = 1 AND done_at IS NULL", params: [orgId, new Date().toISOString()] },
    { text: "DELETE FROM membership_organizations WHERE id = $1", params: [orgId] },
  ]);
}

/** Where a person is only named as the one who did it. */
const DONE_BY: readonly (readonly [string, string])[] = [
  ["identity_api_keys", "created_by"], ["identity_api_keys", "revoked_by"], ["identity_service_principals", "created_by"], ["config_secret_metadata", "created_by"],
  ["integrations_connections", "created_by"], ["integrations_repo_links", "created_by"], ["integrations_storage_credentials", "created_by"], ["integrations_storage_oauth_states", "created_by"],
  ["integrations_storage_grants", "created_by"], ["integrations_storage_connects", "created_by"], ["integrations_ai_grants", "created_by"], ["integrations_import_grants", "created_by"],
  ["membership_organization_invitations", "invited_by"], ["support_support_action_records", "actor_id"],
];
const SAYS = { events_event_log: ["payload"], events_audit_entries: ["payload", "description"] } as const;

/**
 * Everything of a person that is not a workspace's: call it once the workspaces
 * that end with them have ended. `userId`: as the database has it. What others
 * go on using stays, with "deleted" where the person was. The user's row goes last, with what says that they are being deleted.
 */
export async function erasePerson(db: SqlExecutor, userId: string): Promise<void> {
  const user = (await db.execute("SELECT email, email_lower FROM identity_users WHERE id = $1", [userId])).rows[0];
  const publicId = `usr_${userId.replaceAll("-", "")}`;
  // Some tables have the one, some the other.
  const either = (c: string) => `${c} IN ($1, $2)`;
  const ids = [userId, publicId];
  const email = (user?.email_lower as string | undefined) ?? null;

  // Before their place in the workspaces goes, which says where to look.
  for (const [table, columns] of Object.entries(SAYS)) {
    await db.execute(`UPDATE ${table} SET actor_id = '${DELETED}'${table === "events_event_log" ? ", actor_session_id = NULL, actor_ip = NULL" : ""} WHERE ${either("actor_id")}`, ids);
    await db.execute(`UPDATE ${table} SET subject_id = '${DELETED}', subject_name = NULL WHERE ${either("subject_id")}`, ids);
    for (const c of columns) for (const word of new Set([...ids, ...(email ? [email, user!.email as string] : [])])) {
      await db.execute(
        `UPDATE ${table} SET ${c} = replace(${c}, $3, '${DELETED}') WHERE org_id IN (SELECT org_id FROM membership_organization_members WHERE ${either("subject_id")}) AND instr(${c}, $3) > 0`,
        [...ids, word],
      );
    }
  }

  await clear(db, "notifications_notification_attempts", `notification_id IN (SELECT id FROM notifications_notifications WHERE ${either("recipient_subject_id")} OR lower(recipient_address) = $3)`, [...ids, email]);
  await clear(db, "notifications_notifications", `${either("recipient_subject_id")} OR lower(recipient_address) = $3`, [...ids, email]);
  await clear(db, "notifications_notification_preferences", either("subject_id"), ids);
  if (email) await clear(db, "notifications_notification_suppressions", "lower(address) = $1", [email]);
  await db.execute(`UPDATE membership_organization_invitations SET status = 'revoked', revoked_at = $3 WHERE status = 'pending' AND ${either("invited_by")}`, [...ids, new Date().toISOString()]);
  if (email) await clear(db, "membership_organization_invitations", "email_lower = $1", [email]);
  for (const [table, column] of DONE_BY) await db.execute(`UPDATE ${table} SET ${column} = '${DELETED}' WHERE ${either(column)}`, ids);
  await clear(db, "membership_role_assignments", either("subject_id"), ids);
  await clear(db, "membership_organization_members", either("subject_id"), ids);

  // That a sign-in happened stays for a while; whose and from where does not (`sweepSecurityEvents`).
  await db.execute(`UPDATE identity_security_events SET user_id = NULL, session_id = NULL, challenge_id = NULL, ip = NULL, user_agent = NULL, metadata = '{}' WHERE ${either("user_id")}`, ids);
  for (const t of ["identity_app_codes", "identity_devices", "identity_sessions", "identity_login_challenges", "identity_auth_identities"]) await clear(db, t, "user_id = $1", [userId]);
  // What stays of the deletion is that there was one, and when.
  await executeBatch(db, [
    { text: "DELETE FROM identity_users WHERE id = $1", params: [userId] },
    { text: "DELETE FROM identity_deletion_workspaces WHERE deletion_id IN (SELECT id FROM identity_deletions WHERE user_id = $1)", params: [userId] },
    { text: `UPDATE identity_deletions SET user_id = '${DELETED}:' || id, state = 'done', problem = NULL, finished_at = $2 WHERE user_id = $1`, params: [userId, new Date().toISOString()] },
  ]);
}

/** Security events of nobody any more, older than `before`. */
export async function sweepSecurityEvents(db: SqlExecutor, before: Date): Promise<void> {
  await clear(db, "identity_security_events", "user_id IS NULL AND metadata = '{}' AND occurred_at < $1", [before.toISOString()]);
}

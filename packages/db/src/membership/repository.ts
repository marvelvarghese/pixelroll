import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type {
  AcceptInvitationInput,
  PreviewInvitationInput,
  BootstrapOrganizationInput,
  ChangeMemberRoleInput,
  CreateInvitationInput,
  CreateOrganizationInput,
  CreateOrganizationMemberInput,
  CreateRoleAssignmentInput,
  CursorPosition,
  MembershipRepository,
  MembershipResult,
  Organization,
  OrganizationInvitation,
  OrganizationMember,
  PagedResult,
  PageQueryParams,
  RoleAssignment,
} from "./types.js";
import { isUniqueViolation } from "../d1/errors.js";

function mapOrganization(row: Record<string, unknown>): Organization {
  return {
    id: row.id as string,
    name: row.name as string,
    slug: row.slug as string,
    slugLower: row.slug_lower as string,
    status: row.status as string,
    parentOrgId: (row.parent_org_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
    ...(typeof row.subject_role === "string" ? { subjectRole: row.subject_role } : {}),
  };
}

/** The strongest role a subject ($1) has over the whole organization. */
const SUBJECT_ROLE = `(SELECT ra.role FROM membership_role_assignments ra
             WHERE ra.org_id = o.id AND ra.subject_id = $1 AND ra.scope_kind = 'organization' AND ra.revoked_at IS NULL
             ORDER BY CASE ra.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'builder' THEN 2 ELSE 3 END LIMIT 1) AS subject_role`;

function mapMember(row: Record<string, unknown>): OrganizationMember {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    subjectId: row.subject_id as string,
    subjectType: row.subject_type as string,
    status: row.status as string,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapInvitation(row: Record<string, unknown>): OrganizationInvitation {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    email: row.email as string,
    emailLower: row.email_lower as string,
    role: row.role as string,
    status: row.status as string,
    invitedBy: row.invited_by as string,
    expiresAt: new Date(row.expires_at as string),
    acceptedAt: row.accepted_at ? new Date(row.accepted_at as string) : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
    createdAt: new Date(row.created_at as string),
  };
}

function mapRoleAssignment(row: Record<string, unknown>): RoleAssignment {
  return {
    id: row.id as string,
    orgId: row.org_id as string,
    subjectId: row.subject_id as string,
    subjectType: row.subject_type as string,
    role: row.role as string,
    scopeKind: row.scope_kind as string,
    scopeRef: (row.scope_ref as string) ?? null,
    createdAt: new Date(row.created_at as string),
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
  };
}

function safeError(message: string, cause?: unknown): MembershipResult<never> {
  // Surface the underlying DB error so failures are diagnosable in `wrangler
  // tail` instead of silently collapsing into an opaque internal error. Only
  // the error's name/message/code are logged — never query parameters — so no
  // ids, tokens, or secret material leak into logs.
  if (cause !== undefined) {
    const e = cause as { name?: unknown; message?: unknown; code?: unknown };
    console.error(`[membership-repo] ${message}`, {
      name: typeof e?.name === "string" ? e.name : undefined,
      message: typeof e?.message === "string" ? e.message : undefined,
      code: typeof e?.code === "string" ? e.code : undefined,
    });
  }
  return { ok: false, error: { kind: "internal", message } };
}


const IS_OWNER = "r.role = 'owner' AND r.scope_kind = 'organization' AND r.revoked_at IS NULL";
/** Somebody else owns the organization too. */
const otherOwner = (org: string, subject: string): string =>
  `EXISTS (SELECT 1 FROM membership_role_assignments r INNER JOIN membership_organization_members n ON n.org_id = r.org_id AND n.subject_id = r.subject_id AND n.status = 'active'
           WHERE r.org_id = ${org} AND r.subject_id <> ${subject} AND ${IS_OWNER})`;
/** Seats taken: active members, and open invitations. */
const billable = (org: string, now: string): string => `(
             (SELECT COUNT(*) FROM membership_organization_members
                WHERE org_id = ${org} AND status = 'active')
             +
             (SELECT COUNT(*) FROM membership_organization_invitations
                WHERE org_id = ${org}
                  AND status = 'pending'
                  AND revoked_at IS NULL
                  AND accepted_at IS NULL
                  AND expires_at > ${now}))`;
/** Whoever made an invitation could still make it today: they have not been removed, nor lost the role it takes. */
const INVITER_MAY = `EXISTS (SELECT 1 FROM membership_role_assignments r WHERE r.org_id = membership_organization_invitations.org_id AND r.subject_id = membership_organization_invitations.invited_by
  AND r.scope_kind = 'organization' AND r.revoked_at IS NULL AND (r.role = 'owner' OR (r.role = 'admin' AND membership_organization_invitations.role <> 'owner')))`;

/**
 * How high somebody stands in the organization: 3 for an owner, -1 for nobody.
 * The same order as membership-worker's roles.ts, asked again inside the write,
 * because a role can change between asking and writing.
 */
const RANK_OF_ROLE = (role: string): string => `CASE ${role} WHEN 'owner' THEN 3 WHEN 'admin' THEN 2 WHEN 'viewer' THEN 0 ELSE 1 END`;
const rank = (org: string, subject: string): string =>
  `(SELECT COALESCE(MAX(${RANK_OF_ROLE("r.role")}), -1) FROM membership_role_assignments r WHERE r.org_id = ${org} AND r.subject_id = ${subject} AND r.scope_kind = 'organization' AND r.revoked_at IS NULL AND ${HOLDS})`;
/** A person's role counts only while they are a member; a service principal has no membership. */
const HOLDS = `(r.subject_type <> 'user' OR EXISTS (SELECT 1 FROM membership_organization_members h WHERE h.org_id = r.org_id AND h.subject_id = r.subject_id AND h.status = 'active'))`;
/** They may still manage people, and whoever it is about is not above them. */
const mayManage = (org: string, by: string, subject: string): string => `(${rank(org, by)} >= 2 AND ${rank(org, by)} >= ${rank(org, subject)})`;

export function createMembershipRepository(executor: SqlExecutor): MembershipRepository {
  return {
    async createOrganization(input: CreateOrganizationInput): Promise<MembershipResult<Organization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO membership_organizations (id, name, slug, slug_lower, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.name, input.slug, input.slugLower, input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "organization" } };
        }
        return { ok: true, value: mapOrganization(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "organization" } };
        }
        return safeError("Failed to create organization", err);
      }
    },

    async getOrganizationById(id: string): Promise<MembershipResult<Organization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organizations WHERE id = $1`,
          [id],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapOrganization(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to get organization", err);
      }
    },

    async getOrganizationBySlug(slugLower: string): Promise<MembershipResult<Organization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organizations WHERE slug_lower = $1`,
          [slugLower],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapOrganization(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to get organization by slug", err);
      }
    },

    async listChildOrganizations(parentOrgId: string): Promise<MembershipResult<Organization[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organizations WHERE parent_org_id = $1 AND status <> 'deleted' ORDER BY created_at ASC`,
          [parentOrgId],
        );
        return { ok: true, value: result.rows.map(mapOrganization) };
      } catch (err) {
        return safeError("Failed to list child organizations", err);
      }
    },

    async setOrganizationStatus(orgId: string, status: string, updatedAt: Date): Promise<MembershipResult<Organization>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_organizations SET status = $2, updated_at = $3 WHERE id = $1 AND status <> 'deleted' RETURNING *`,
          [orgId, status, updatedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapOrganization(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to set organization status", err);
      }
    },

    async listOrganizationsForSubject(subjectId: string): Promise<MembershipResult<Organization[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT o.* FROM membership_organizations o
           INNER JOIN membership_organization_members m ON m.org_id = o.id
           WHERE m.subject_id = $1 AND m.status = 'active'`,
          [subjectId],
        );
        return { ok: true, value: result.rows.map(mapOrganization) };
      } catch (err) {
        return safeError("Failed to list organizations for subject", err);
      }
    },

    async listOrganizationsForSubjectPaged(subjectId: string, params: PageQueryParams): Promise<MembershipResult<PagedResult<Organization>>> {
      try {
        const fetchLimit = params.limit + 1;
        let sql: string;
        let values: unknown[];
        if (params.cursor) {
          sql = `SELECT o.*, ${SUBJECT_ROLE} FROM membership_organizations o
           INNER JOIN membership_organization_members m ON m.org_id = o.id
           WHERE m.subject_id = $1 AND m.status = 'active'
             AND (o.created_at, o.id) < ($3, $4)
           ORDER BY o.created_at DESC, o.id DESC
           LIMIT $2`;
          values = [subjectId, fetchLimit, params.cursor.createdAt, params.cursor.id];
        } else {
          sql = `SELECT o.*, ${SUBJECT_ROLE} FROM membership_organizations o
           INNER JOIN membership_organization_members m ON m.org_id = o.id
           WHERE m.subject_id = $1 AND m.status = 'active'
           ORDER BY o.created_at DESC, o.id DESC
           LIMIT $2`;
          values = [subjectId, fetchLimit];
        }
        const result = await executor.execute<Record<string, unknown>>(sql, values);
        const rows = result.rows.map(mapOrganization);
        let nextCursor: CursorPosition | null = null;
        if (rows.length > params.limit) {
          rows.pop();
          const last = rows[rows.length - 1]!;
          nextCursor = { createdAt: last.createdAt.toISOString(), id: last.id };
        }
        return { ok: true, value: { items: rows, nextCursor } };
      } catch (err) {
        return safeError("Failed to list organizations for subject", err);
      }
    },

    async bootstrapOrganization(input: BootstrapOrganizationInput): Promise<MembershipResult<{ org: Organization; member: OrganizationMember; roleAssignment: RoleAssignment }>> {
      // ONE ATOMIC BATCH, NOT ONE CTE. This was a single Postgres statement
      // (`WITH new_org AS (INSERT … RETURNING *) …` and `row_to_json`), and
      // SQLite has neither, so on D1 it failed with `near "INSERT": syntax
      // error` and every first sign-in ended at "Failed to create
      // organization". D1's batch runs the three inserts in one transaction.
      // Plain inserts, no ON CONFLICT: a taken slug or a reused id raises a
      // unique violation, the batch rolls back all three, and the caller gets
      // a conflict with nothing half-written.
      const { org, member, roleAssignment } = input;
      try {
        const [orgResult, memberResult, roleResult] = await executeBatch(executor, [
          {
            text: `INSERT INTO membership_organizations (id, name, slug, slug_lower, parent_org_id, created_at, updated_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $6)
                   RETURNING *`,
            params: [org.id, org.name, org.slug, org.slugLower, org.parentOrgId ?? null, org.createdAt.toISOString()],
          },
          {
            text: `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at)
                   VALUES ($1, $2, $3, $4, $5, $5)
                   RETURNING *`,
            params: [member.id, member.orgId, member.subjectId, member.subjectType, member.createdAt.toISOString()],
          },
          {
            text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                   RETURNING *`,
            params: [
              roleAssignment.id, roleAssignment.orgId, roleAssignment.subjectId, roleAssignment.subjectType,
              roleAssignment.role, roleAssignment.scopeKind, roleAssignment.scopeRef ?? null, roleAssignment.createdAt.toISOString(),
            ],
          },
        ]);
        const orgRow = orgResult?.rows[0];
        const memberRow = memberResult?.rows[0];
        const roleRow = roleResult?.rows[0];
        if (!orgRow || !memberRow || !roleRow) {
          return { ok: false, error: { kind: "conflict", entity: "organization" } };
        }
        return {
          ok: true,
          value: {
            org: mapOrganization(orgRow),
            member: mapMember(memberRow),
            roleAssignment: mapRoleAssignment(roleRow),
          },
        };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "organization" } };
        }
        return safeError("Failed to bootstrap organization", err);
      }
    },

    async createMember(input: CreateOrganizationMemberInput): Promise<MembershipResult<OrganizationMember>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $5)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.orgId, input.subjectId, input.subjectType, input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "organization_member" } };
        }
        return { ok: true, value: mapMember(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "organization_member" } };
        }
        return safeError("Failed to create member", err);
      }
    },

    async getMemberById(orgId: string, memberId: string): Promise<MembershipResult<OrganizationMember>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organization_members WHERE org_id = $1 AND id = $2`,
          [orgId, memberId],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const member = mapMember(result.rows[0]!);
        if (member.status === "removed") {
          return { ok: false, error: { kind: "removed" } };
        }
        return { ok: true, value: member };
      } catch (err) {
        return safeError("Failed to get member", err);
      }
    },

    async memberStatus(orgId: string, subjectId: string): Promise<MembershipResult<"active" | "removed" | "never">> {
      try {
        const result = await executor.execute<Record<string, unknown>>(`SELECT status FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2`, [orgId, subjectId]);
        const row = result.rows[0];
        return { ok: true, value: row ? (row.status === "active" ? "active" : "removed") : "never" };
      } catch (err) {
        return safeError("Failed to read a membership", err);
      }
    },

    async listMembers(orgId: string): Promise<MembershipResult<OrganizationMember[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_organization_members WHERE org_id = $1 AND status = 'active'`,
          [orgId],
        );
        return { ok: true, value: result.rows.map(mapMember) };
      } catch (err) {
        return safeError("Failed to list members", err);
      }
    },

    async listMembersPaged(orgId: string, params: PageQueryParams): Promise<MembershipResult<PagedResult<OrganizationMember>>> {
      try {
        const fetchLimit = params.limit + 1;
        let sql: string;
        let values: unknown[];
        if (params.cursor) {
          sql = `SELECT * FROM membership_organization_members
           WHERE org_id = $1 AND status = 'active'
             AND (created_at, id) < ($3, $4)
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [orgId, fetchLimit, params.cursor.createdAt, params.cursor.id];
        } else {
          sql = `SELECT * FROM membership_organization_members
           WHERE org_id = $1 AND status = 'active'
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [orgId, fetchLimit];
        }
        const result = await executor.execute<Record<string, unknown>>(sql, values);
        const rows = result.rows.map(mapMember);
        let nextCursor: CursorPosition | null = null;
        if (rows.length > params.limit) {
          rows.pop();
          const last = rows[rows.length - 1]!;
          nextCursor = { createdAt: last.createdAt.toISOString(), id: last.id };
        }
        return { ok: true, value: { items: rows, nextCursor } };
      } catch (err) {
        return safeError("Failed to list members", err);
      }
    },

    async removeMember(orgId: string, memberId: string, updatedAt: Date, by?: string): Promise<MembershipResult<OrganizationMember>> {
      try {
        // One batch: whoever is removed has no role left, whatever else fails.
        // The last owner stays, also when two owners leave at the same moment.
        const at = updatedAt.toISOString();
        const [result] = await executeBatch(executor, [
          {
            text: `UPDATE membership_organization_members
                   SET status = 'removed', updated_at = $3
                   WHERE org_id = $1 AND id = $2 AND status = 'active'
                     AND (NOT EXISTS (SELECT 1 FROM membership_role_assignments r WHERE r.org_id = $1 AND r.subject_id = membership_organization_members.subject_id AND ${IS_OWNER})
                          OR ${otherOwner("$1", "membership_organization_members.subject_id")})
                     ${by === undefined ? "" : `AND (subject_id = $4 OR ${mayManage("$1", "$4", "membership_organization_members.subject_id")})`}
                   RETURNING *`,
            params: by === undefined ? [orgId, memberId, at] : [orgId, memberId, at, by],
          },
          {
            text: `UPDATE membership_role_assignments
                   SET revoked_at = $3
                   WHERE org_id = $1 AND revoked_at IS NULL
                     AND subject_id = (SELECT subject_id FROM membership_organization_members WHERE org_id = $1 AND id = $2 AND status = 'removed')
                   RETURNING *`,
            params: [orgId, memberId, at],
          },
        ]);
        if (!result?.rows[0]) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapMember(result.rows[0]) };
      } catch (err) {
        return safeError("Failed to remove member", err);
      }
    },

    async changeMemberRole(input: ChangeMemberRoleInput): Promise<MembershipResult<RoleAssignment>> {
      try {
        // One batch. The new role goes in as one that has ended, if all of it is
        // still allowed at this moment; the others end; then it begins. A person
        // removed meanwhile gets no role, and nobody is left with two or none.
        const at = input.at.toISOString();
        const [, , result] = await executeBatch(executor, [
          {
            text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at, revoked_at)
                   SELECT $1, m.org_id, m.subject_id, m.subject_type, $4, 'organization', NULL, $5, $5
                   FROM membership_organization_members m
                   WHERE m.org_id = $2 AND m.id = $3 AND m.status = 'active'
                     AND ${mayManage("$2", "$6", "m.subject_id")} AND ${rank("$2", "$6")} >= ${RANK_OF_ROLE("$4")}
                     AND ($4 = 'owner' OR ${otherOwner("$2", "m.subject_id")})
                   RETURNING *`,
            params: [input.id, input.orgId, input.memberId, input.role, at, input.by],
          },
          {
            text: `UPDATE membership_role_assignments
                   SET revoked_at = $3
                   WHERE org_id = $2 AND scope_kind = 'organization' AND revoked_at IS NULL
                     AND subject_id = (SELECT r.subject_id FROM membership_role_assignments r WHERE r.id = $1)
                   RETURNING *`,
            params: [input.id, input.orgId, at],
          },
          { text: `UPDATE membership_role_assignments SET revoked_at = NULL WHERE id = $1 RETURNING *`, params: [input.id] },
        ]);
        const row = result?.rows[0];
        return row ? { ok: true, value: mapRoleAssignment(row) } : { ok: false, error: { kind: "conflict", entity: "role_assignment" } };
      } catch (err) {
        return safeError("Failed to change a role", err);
      }
    },

    async createInvitation(input: CreateInvitationInput): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO membership_organization_invitations (id, org_id, email, email_lower, role, token_hash, invited_by, expires_at, created_at)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
           WHERE ${input.limit === undefined ? "1 = 1" : `${billable("$2", "$9")} < $10`}
           ON CONFLICT (id) DO NOTHING
           RETURNING id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at`,
          [input.id, input.orgId, input.email, input.emailLower, input.role, input.tokenHash, input.invitedBy, input.expiresAt.toISOString(), input.createdAt.toISOString(), ...(input.limit === undefined ? [] : [input.limit])],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "invitation" } };
        }
        return { ok: true, value: mapInvitation(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "invitation" } };
        }
        return safeError("Failed to create invitation", err);
      }
    },

    async getInvitationById(orgId: string, invitationId: string): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations WHERE org_id = $1 AND id = $2`,
          [orgId, invitationId],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const inv = mapInvitation(result.rows[0]!);
        if (inv.revokedAt !== null) {
          return { ok: false, error: { kind: "revoked" } };
        }
        if (inv.acceptedAt !== null) {
          return { ok: false, error: { kind: "already_accepted" } };
        }
        if (inv.expiresAt < new Date()) {
          return { ok: false, error: { kind: "expired" } };
        }
        return { ok: true, value: inv };
      } catch (err) {
        return safeError("Failed to get invitation", err);
      }
    },

    async getInvitationByTokenHash(tokenHash: string): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations WHERE token_hash = $1`,
          [tokenHash],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const inv = mapInvitation(result.rows[0]!);
        if (inv.revokedAt !== null) {
          return { ok: false, error: { kind: "revoked" } };
        }
        if (inv.acceptedAt !== null) {
          return { ok: false, error: { kind: "already_accepted" } };
        }
        if (inv.expiresAt < new Date()) {
          return { ok: false, error: { kind: "expired" } };
        }
        return { ok: true, value: inv };
      } catch (err) {
        return safeError("Failed to get invitation by token", err);
      }
    },

    async listInvitations(orgId: string): Promise<MembershipResult<OrganizationInvitation[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations WHERE org_id = $1`,
          [orgId],
        );
        return { ok: true, value: result.rows.map(mapInvitation) };
      } catch (err) {
        return safeError("Failed to list invitations", err);
      }
    },

    async listInvitationsPaged(orgId: string, params: PageQueryParams): Promise<MembershipResult<PagedResult<OrganizationInvitation>>> {
      try {
        const fetchLimit = params.limit + 1;
        let sql: string;
        let values: unknown[];
        if (params.cursor) {
          sql = `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations
           WHERE org_id = $1
             AND (created_at, id) < ($3, $4)
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [orgId, fetchLimit, params.cursor.createdAt, params.cursor.id];
        } else {
          sql = `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations
           WHERE org_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2`;
          values = [orgId, fetchLimit];
        }
        const result = await executor.execute<Record<string, unknown>>(sql, values);
        const rows = result.rows.map(mapInvitation);
        let nextCursor: CursorPosition | null = null;
        if (rows.length > params.limit) {
          rows.pop();
          const last = rows[rows.length - 1]!;
          nextCursor = { createdAt: last.createdAt.toISOString(), id: last.id };
        }
        return { ok: true, value: { items: rows, nextCursor } };
      } catch (err) {
        return safeError("Failed to list invitations", err);
      }
    },

    async revokeInvitation(orgId: string, invitationId: string, revokedAt: Date): Promise<MembershipResult<OrganizationInvitation>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_organization_invitations
           SET status = 'revoked', revoked_at = $3
           WHERE org_id = $1 AND id = $2 AND status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL
           RETURNING id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at`,
          [orgId, invitationId, revokedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapInvitation(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to revoke invitation", err);
      }
    },

    async previewInvitation(input: PreviewInvitationInput): Promise<MembershipResult<{ organization: { id: string; name: string; slug: string }; role: string; expiresAt: Date; member: boolean }>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT o.id, o.name, o.slug, membership_organization_invitations.role, membership_organization_invitations.expires_at,
                  EXISTS (SELECT 1 FROM membership_organization_members m WHERE m.org_id = $2 AND m.subject_id = $4 AND m.status = 'active') AS member
           FROM membership_organization_invitations
           INNER JOIN membership_organizations o ON o.id = membership_organization_invitations.org_id
           WHERE token_hash = $1 AND org_id = $2 AND email_lower IN ('', $3) AND membership_organization_invitations.status = 'pending'
             AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > $5 AND ${INVITER_MAY}`,
          [input.tokenHash, input.orgId, input.emailLower, input.subjectId, input.now.toISOString()],
        );
        const row = result.rows[0];
        if (!row) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: { organization: { id: row.id as string, name: row.name as string, slug: row.slug as string }, role: row.role as string, expiresAt: new Date(row.expires_at as string), member: Number(row.member) === 1 } };
      } catch (err) {
        return safeError("Failed to read an invitation", err);
      }
    },

    async acceptInvitation(input: AcceptInvitationInput): Promise<MembershipResult<{ invitation: OrganizationInvitation; member: OrganizationMember; roleAssignment: RoleAssignment }>> {
      try {
        const checkResult = await executor.execute<Record<string, unknown>>(
          `SELECT id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at
           FROM membership_organization_invitations WHERE token_hash = $1`,
          [input.tokenHash],
        );
        if (checkResult.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        const inv = mapInvitation(checkResult.rows[0]!);
        if (inv.orgId !== input.orgId) {
          return { ok: false, error: { kind: "not_found" } };
        }
        // An invitation without an address is for whoever has the link.
        if (inv.emailLower !== "" && inv.emailLower !== input.emailLower) {
          return { ok: false, error: { kind: "not_found" } };
        }
        if (inv.revokedAt !== null) {
          return { ok: false, error: { kind: "revoked" } };
        }
        if (inv.acceptedAt !== null) {
          return { ok: false, error: { kind: "already_accepted" } };
        }
        if (inv.expiresAt < input.acceptedAt) {
          return { ok: false, error: { kind: "expired" } };
        }

        // One atomic batch. The role goes in first, if the invitation is still
        // open, and its id, made for this request alone, is what the other two
        // go by: of many who try at the same moment one gets in.
        const acceptedAt = input.acceptedAt.toISOString();
        const [roleResult, memberResult, invResult] = await executeBatch(executor, [
          {
            text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
                   SELECT $1, org_id, $2, $3, role, 'organization', NULL, $4
                   FROM membership_organization_invitations
                   WHERE token_hash = $5 AND org_id = $6 AND email_lower IN ('', $7) AND status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > $4
                     AND ${INVITER_MAY}
                     AND NOT EXISTS (SELECT 1 FROM membership_organization_members m WHERE m.org_id = $6 AND m.subject_id = $2 AND m.status = 'active')
                   RETURNING *`,
            params: [input.roleAssignmentId, input.subjectId, input.subjectType, acceptedAt, input.tokenHash, input.orgId, input.emailLower],
          },
          {
            text: `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at)
                   SELECT $1, org_id, subject_id, subject_type, $2, $2
                   FROM membership_role_assignments
                   WHERE id = $3
                   ON CONFLICT (org_id, subject_id) DO UPDATE SET status = 'active', updated_at = excluded.updated_at
                   RETURNING *`,
            params: [input.memberId, acceptedAt, input.roleAssignmentId],
          },
          {
            text: `UPDATE membership_organization_invitations
                   SET status = 'accepted', accepted_at = $2
                   WHERE token_hash = $1 AND EXISTS (SELECT 1 FROM membership_role_assignments r WHERE r.id = $3)
                   RETURNING id, org_id, email, email_lower, role, status, invited_by, expires_at, accepted_at, revoked_at, created_at`,
            params: [input.tokenHash, acceptedAt, input.roleAssignmentId],
          },
        ]);
        const invRow = invResult?.rows[0];
        const memberRow = memberResult?.rows[0];
        const roleRow = roleResult?.rows[0];
        if (!invRow || !memberRow || !roleRow) {
          // The invitation is still open. Is this person here already?
          const here = await executor.execute(`SELECT 1 AS yes FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2 AND status = 'active'`, [input.orgId, input.subjectId]);
          if (here.rows.length > 0) return { ok: false, error: { kind: "conflict", entity: "organization_member" } };
          return { ok: false, error: { kind: "not_found" } };
        }
        return {
          ok: true,
          value: {
            invitation: mapInvitation(invRow),
            member: mapMember(memberRow),
            roleAssignment: mapRoleAssignment(roleRow),
          },
        };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "organization_member" } };
        }
        return safeError("Failed to accept invitation", err);
      }
    },

    async createRoleAssignment(input: CreateRoleAssignmentInput): Promise<MembershipResult<RoleAssignment>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [input.id, input.orgId, input.subjectId, input.subjectType, input.role, input.scopeKind, input.scopeRef ?? null, input.createdAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "conflict", entity: "role_assignment" } };
        }
        return { ok: true, value: mapRoleAssignment(result.rows[0]!) };
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          return { ok: false, error: { kind: "conflict", entity: "role_assignment" } };
        }
        return safeError("Failed to create role assignment", err);
      }
    },

    async listRoleAssignments(orgId: string, subjectId: string): Promise<MembershipResult<RoleAssignment[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_role_assignments r WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL AND ${HOLDS}`,
          [orgId, subjectId],
        );
        return { ok: true, value: result.rows.map(mapRoleAssignment) };
      } catch (err) {
        return safeError("Failed to list role assignments", err);
      }
    },

    async listRoleAssignmentsForSubjects(
      orgId: string,
      subjectIds: string[],
    ): Promise<MembershipResult<Map<string, RoleAssignment[]>>> {
      const map = new Map<string, RoleAssignment[]>();
      if (subjectIds.length === 0) return { ok: true, value: map };
      try {
        // PERF3 (task 0132): one batched query instead of N per-member queries.
        // NOTE: use a parameterized IN (...) list of scalar text params rather
        // than `= ANY($2)` with a JS array. The pg driver runs with
        // `fetch_types: false` (executor.ts), which leaves array parameters
        // without a resolvable element-type OID and makes `ANY($array)` throw
        // at bind time — that surfaced as a hard 500 on the members list. A
        // scalar IN list avoids array serialization entirely.
        const placeholders = subjectIds.map((_, i) => `$${i + 2}`).join(", ");
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT * FROM membership_role_assignments
           WHERE org_id = $1 AND subject_id IN (${placeholders}) AND revoked_at IS NULL`,
          [orgId, ...subjectIds],
        );
        for (const id of subjectIds) map.set(id, []);
        for (const row of result.rows) {
          const ra = mapRoleAssignment(row);
          const bucket = map.get(ra.subjectId);
          if (bucket) bucket.push(ra);
          else map.set(ra.subjectId, [ra]);
        }
        return { ok: true, value: map };
      } catch (err) {
        return safeError("Failed to list role assignments for subjects", err);
      }
    },

    async revokeRoleAssignment(orgId: string, assignmentId: string, revokedAt: Date): Promise<MembershipResult<RoleAssignment>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_role_assignments
           SET revoked_at = $3
           WHERE org_id = $1 AND id = $2 AND revoked_at IS NULL
             AND (role <> 'owner' OR scope_kind <> 'organization' OR ${otherOwner("$1", "membership_role_assignments.subject_id")})
           RETURNING *`,
          [orgId, assignmentId, revokedAt.toISOString()],
        );
        if (result.rowCount === 0) {
          return { ok: false, error: { kind: "not_found" } };
        }
        return { ok: true, value: mapRoleAssignment(result.rows[0]!) };
      } catch (err) {
        return safeError("Failed to revoke role assignment", err);
      }
    },

    async revokeAllRoleAssignments(orgId: string, subjectId: string, revokedAt: Date): Promise<MembershipResult<RoleAssignment[]>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `UPDATE membership_role_assignments
           SET revoked_at = $3
           WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL
           RETURNING *`,
          [orgId, subjectId, revokedAt.toISOString()],
        );
        return { ok: true, value: result.rows.map(mapRoleAssignment) };
      } catch (err) {
        return safeError("Failed to revoke all role assignments", err);
      }
    },

    async countActiveOwners(orgId: string): Promise<MembershipResult<number>> {
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT COUNT(*) AS cnt
           FROM membership_role_assignments ra
           INNER JOIN membership_organization_members m
             ON m.org_id = ra.org_id AND m.subject_id = ra.subject_id
           WHERE ra.org_id = $1
             AND ra.role = 'owner'
             AND ra.scope_kind = 'organization'
             AND ra.revoked_at IS NULL
             AND m.status = 'active'`,
          [orgId],
        );
        const cnt = Number(result.rows[0]?.cnt ?? 0);
        return { ok: true, value: cnt };
      } catch (err) {
        return safeError("Failed to count active owners", err);
      }
    },

    async countBillableMembers(orgId: string, now: Date): Promise<MembershipResult<number>> {
      // A "billable" seat is anything that grows the active membership of an
      // organization. We count:
      //   1) active organization members; plus
      //   2) pending invitations (not accepted, not revoked, not expired).
      // The two populations are disjoint by construction: an invitation that
      // has been accepted is no longer 'pending' and instead surfaces as an
      // active organization_members row, which the first sub-count picks up.
      // Both sub-counts are evaluated in a single round-trip to keep this
      // helper cheap enough to call on the create-invitation hot path.
      try {
        const result = await executor.execute<Record<string, unknown>>(
          `SELECT ${billable("$1", "$2")} AS cnt`,
          [orgId, now.toISOString()],
        );
        const cnt = Number(result.rows[0]?.cnt ?? 0);
        return { ok: true, value: cnt };
      } catch (err) {
        return safeError("Failed to count billable members", err);
      }
    },
  };
}

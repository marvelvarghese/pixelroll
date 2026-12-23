export interface PublicOrganization {
  id: string;
  name: string;
  slug: string;
  /**
   * Lifecycle status (e.g. 'active', 'suspended'). Optional — populated by the
   * organization list so the console can surface a frozen-child warning (MO3);
   * other endpoints may omit it.
   */
  status?: string;
  createdAt: string;
  /**
   * What the person asking is here: owner, admin, builder, viewer or
   * billing_admin. In the organization list only, so the console can say who
   * may change something instead of offering it; the API decides either way.
   */
  role?: string;
}

export interface CreateOrganizationRequest {
  name: string;
  slug?: string;
}

export interface CreateOrganizationResponse {
  organization: PublicOrganization;
  membership: {
    role: string;
    joinedAt: string;
  };
}

export interface ListOrganizationsResponse {
  organizations: PublicOrganization[];
}

export interface GetOrganizationResponse {
  organization: PublicOrganization;
}

export interface PublicMemberRoleAssignment {
  role: string;
  scopeKind: string;
}

export interface PublicMember {
  id: string;
  subjectType: string;
  subjectId: string;
  /** What they call themselves, for other members; null when they gave no name. Never an e-mail address. In the member list only. */
  displayName?: string | null;
  status: string;
  joinedAt: string;
  roles: PublicMemberRoleAssignment[];
}

/** GET …/members/{mem}/sharing: what ends when this person leaves or is removed. For them, and for whoever may remove them. */
export interface MemberSharing {
  links: number;
  partners: number;
  /** Albums of theirs that others see; they are no longer shared then. */
  ownAlbums: number;
  /** Libraries of theirs that stay shared, and with whom. */
  libraries: { id: string; name: string; people: string[] }[];
}

export interface ListMembersResponse {
  members: PublicMember[];
}

export const ORGANIZATION_ROLES = ["owner", "admin", "builder", "viewer", "billing_admin"] as const;
export type InvitationRole = (typeof ORGANIZATION_ROLES)[number];

export interface CreateInvitationRequest {
  /** Only somebody with this address can accept it; left out: whoever has the link. */
  email?: string;
  role: InvitationRole;
}

export interface PublicInvitation {
  id: string;
  /** Empty: for whoever has the link. */
  email: string;
  role: string;
  status: string;
  invitedBy: string;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

export interface CreateInvitationResponse {
  invitation: PublicInvitation;
  /** The secret of the link, where invitations are links: told here and never again, for only its hash is kept. */
  token?: string;
  delivery?: { mode: string; token: string };
}

export interface ListInvitationsResponse {
  invitations: PublicInvitation[];
}

export interface RevokeInvitationResponse {
  invitation: PublicInvitation;
}

export interface UpdateMemberRoleRequest {
  role: string;
}

export interface UpdateMemberRoleResponse {
  member: PublicMember;
}

export interface RemoveMemberResponse {
  member: PublicMember;
}

export interface AcceptInvitationRequest {
  token: string;
}

/** POST …/invitations/preview: what an invitation leads to, for somebody it would let in. */
export interface PreviewInvitationResponse {
  organization: { id: string; name: string; slug: string };
  role: string;
  expiresAt: string;
  alreadyMember: boolean;
}

export interface AcceptInvitationResponse {
  invitation: PublicInvitation;
  membership: {
    id: string;
    role: string;
    joinedAt: string;
    status: string;
  };
}

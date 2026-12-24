/** Deleting an account (PXN-2): /v1/auth/account/deletion. */

/** What becomes of the photo files on the person's own storage. */
export type DeletionFiles = "keep" | "delete";

export interface DeletionWorkspace {
  id: string;
  slug: string;
  name: string;
  /** Others in it. */
  people: number;
  /** `ends` with the account; `goes_on` without the person; `hand_over`: the account cannot be deleted before this workspace has another owner. */
  what: "ends" | "goes_on" | "hand_over";
}

/** GET …/deletion: what would go. */
export interface DeletionPreview {
  email: string;
  workspaces: DeletionWorkspace[];
  /** Days in which it can still be stopped. */
  undoDays: number;
}

/** POST …/deletion:code. The code goes to the account's address, and is good for this alone. */
export interface DeletionCode {
  challengeId: string;
  expiresAt: string;
  emailHint: string;
  /** Only where mail is not sent. */
  code?: string;
}

/** POST …/deletion */
export interface DeleteAccountRequest {
  /** The account's address, typed. */
  confirm: string;
  challengeId: string;
  code: string;
  files: DeletionFiles;
}
export interface DeleteAccountResponse {
  /** The account is closed. What was in it goes from this time on. */
  startsAt: string;
}

/** What a Worker answers identity-worker when it has done a piece of a deletion. */
export interface ErasureStep {
  done: boolean;
  /** Ask again at once, there is more to do. Otherwise in some minutes. */
  soon?: boolean;
}

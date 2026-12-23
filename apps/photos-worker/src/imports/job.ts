import type { ImportItemReason, ImportItemState, ImportKind, ImportProblem, ImportState } from "@saas/contracts/photos-imports";
import type { Opened } from "../open.js";

// What the parts of an import share (import design §1; PXM-1).

export interface ImportRow {
  id: string;
  library_id: string;
  user_id: string;
  kind: ImportKind;
  source: string;
  options: string;
  state: ImportState;
  phase: string;
  cursor: string;
  run: number;
  waits: number;
  problem: ImportProblem | null;
  credential_ref: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

export interface ItemRow {
  ref: string;
  name: string;
  size_bytes: number;
  state: ImportItemState;
  reason: ImportItemReason | null;
  asset_id: string | null;
  attempts: number;
  detail: string | null;
  upload_id: string | null;
}

/** Where a phase goes on, and what it counted; each source keeps what it needs. */
export type Cursor = Record<string, unknown> & { other?: number };

export interface Job {
  /** Opened anew in every step, as the person whose import it is: what they may no longer do is not done for them. */
  o: Opened;
  row: ImportRow;
  cursor: Cursor;
}

/** What a piece of work came to. */
export type Outcome =
  /** There is more, now. */
  | { next: "more" }
  /** Not now. `progress`: something was done all the same. */
  | { next: "wait"; ms: number; problem?: ImportProblem; progress?: boolean }
  /** Only a person can help. */
  | { next: "stop"; problem: ImportProblem }
  /** This phase is over. */
  | { next: "done" };

/** Whatever one file ran into holds for all of them: the step ends with this. */
export class Halt extends Error {
  constructor(readonly outcome: Extract<Outcome, { next: "wait" | "stop" }>) {
    super("the import waits or stops");
  }
}

/** A source that is ready to be read. */
export interface Work {
  /** A page of what there is, as items; changes the job's cursor. */
  find(): Promise<Outcome>;
  /** Some of what waits. */
  take(): Promise<Outcome>;
}

/** Makes a source ready for one step, or says why this person cannot use it (any more). `unknown`: nobody could say. */
export type Source = (j: Job) => Promise<Work | ImportProblem | "unknown">;

export type SourceCode =
  /** It does not answer, or says it cannot now. */
  | "unavailable"
  /** The key is not taken, or may not do this. */
  | "refused"
  | "not_found"
  /** Whatever answers there is not what it should be, or not one this can read. */
  | "unsupported";

/** A source that did not give what was asked of it, in our words and never its own. */
export class SourceError extends Error {
  constructor(
    readonly code: SourceCode,
    readonly status: number | null = null,
  ) {
    super(`source: ${code}${status ? ` (${status})` : ""}`);
  }
}

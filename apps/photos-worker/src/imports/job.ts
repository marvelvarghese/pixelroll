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

export interface Source {
  /** What it needs besides the library: false when the person may no longer use it. */
  allowed(j: Job): Promise<ImportProblem | "unknown" | null>;
  /** A page of what there is, as items; changes `j.cursor`. */
  find(j: Job): Promise<Outcome>;
  /** Some of what waits. */
  take(j: Job): Promise<Outcome>;
}

import type { Plan } from "../domain/plan.ts";

/**
 * Names one saved state. The revision alone is not enough: after a
 * replacement, a different plan may be stored under the same number.
 */
export interface PlanVersion {
  readonly planId: string;
  readonly revision: number;
}

export interface StorageFailure {
  readonly ok: false;
  readonly code: "storage_failed";
  readonly message: string;
}

export interface StaleRevision {
  readonly ok: false;
  readonly code: "stale_revision";
  /** What is stored now; null when nothing is. */
  readonly stored: PlanVersion | null;
}

export type LoadOutcome = { readonly ok: true; readonly plan: Plan | null } | StorageFailure;
export type StoreOutcome = { readonly ok: true } | StaleRevision | StorageFailure;

/**
 * Holds at most one plan. Implementations return every failure as an outcome,
 * share no objects with their callers, and refuse a plan that `load` could not
 * return later.
 */
export interface PlanStore {
  /** The saved plan exactly as saved, or null when there is none. */
  load(): Promise<LoadOutcome>;
  /**
   * Stores the plan if `base` is what is stored now, where null means nothing.
   * The comparison and the write are one atomic step, so of two saves from the
   * same base only one succeeds. A refusal changes nothing.
   */
  save(plan: Plan, base: PlanVersion | null): Promise<StoreOutcome>;
}

export function versionOf({ id, revision }: Plan): PlanVersion {
  return { planId: id, revision };
}

/** What a save does to the one earlier plan that an undo can go back to. */
export type UndoEffect =
  /** Leaves it alone, as an ordinary edit does. */
  | "keep"
  /** Remembers the plan that this save replaces, instead of the one before. */
  | "remember"
  | "forget";

/**
 * A plan store that also holds what the last accepted repair replaced. Edits and
 * views need only `PlanStore`.
 */
export interface RepairStore extends PlanStore {
  /**
   * Saves as `PlanStore` does, and changes the remembered plan in the same atomic
   * step; "keep" is the default. A save under another plan id always forgets,
   * because the remembered plan belongs to the one that is gone.
   */
  save(plan: Plan, base: PlanVersion | null, undo?: UndoEffect): Promise<StoreOutcome>;
  /** The plan that the last accepted repair replaced, or null when there is nothing to undo. */
  loadBeforeRepair(): Promise<LoadOutcome>;
}

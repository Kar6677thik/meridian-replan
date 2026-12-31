import type { StorageFailure } from "./plan-store.ts";

/** What is stored in the plan's place when it cannot be read as a plan. */
export interface UnreadableRecord {
  /** The record exactly as stored, or null when it is not text. */
  readonly text: string | null;
}

export type InspectOutcome = { readonly ok: true; readonly record: UnreadableRecord | null } | StorageFailure;
export type DiscardOutcome =
  { readonly ok: true } | { readonly ok: false; readonly code: "record_changed" } | StorageFailure;

/**
 * The way out when a store refuses to load and, by design, to overwrite what it
 * holds. Every implementation of `PlanStore` that can hold such a record offers it.
 */
export interface UnreadableRecords {
  /** The stored record if it cannot be read; null when there is none or it is a readable plan. */
  inspect(): Promise<InspectOutcome>;
  /**
   * Deletes the record that `inspect` returned. The comparison and the deletion
   * are one atomic step, so a readable plan, or a record nobody was asked
   * about, is never deleted.
   */
  discard(record: UnreadableRecord): Promise<DiscardOutcome>;
}

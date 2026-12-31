import { type PasteError, type PasteSession, parsePaste } from "../domain/paste.ts";
import type { Plan } from "../domain/plan.ts";
import { decodeSnapshot, encodeSnapshot, type SnapshotError } from "../domain/snapshot.ts";
import { type PlanDiagnostic, validatePlan } from "../domain/validate.ts";
import { type PlanStore, type PlanVersion, type StaleRevision, type StorageFailure, versionOf } from "./plan-store.ts";

export interface Saved {
  readonly ok: true;
  /** The plan as stored, with its new revision. */
  readonly plan: Plan;
}

export interface Invalid<Code extends string, Problem> {
  readonly ok: false;
  readonly code: Code;
  readonly errors: readonly Problem[];
}

export interface ReplacementNotConfirmed {
  readonly ok: false;
  readonly code: "replacement_not_confirmed";
  /** What the organizer would lose. Pass it back as `replacing` once they agree. */
  readonly stored: PlanVersion | null;
}

export type ReplaceOutcome = Saved | ReplacementNotConfirmed | StorageFailure;
export type CreateOutcome = ReplaceOutcome | Invalid<"invalid_paste", PasteError>;
export type ImportOutcome = ReplaceOutcome | Invalid<"invalid_snapshot", SnapshotError>;
export type EditOutcome = Saved | Invalid<"invalid_plan", PlanDiagnostic> | StaleRevision | StorageFailure;
export type ExportEditOutcome = { readonly ok: true; readonly text: string } | Invalid<"invalid_plan", PlanDiagnostic>;
export type ExportOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly code: "nothing_saved" }
  | StorageFailure;

/**
 * Saves pasted rows as a new plan. `replacing` is the saved plan the organizer
 * agreed to give up, or null if they were not asked. The session needs a fresh
 * plan id, because the id is how other tabs notice the replacement.
 */
export async function createPlan(
  store: PlanStore,
  text: string,
  session: PasteSession,
  replacing: PlanVersion | null,
): Promise<CreateOutcome> {
  const parsed = parsePaste(text, session);
  if (!parsed.ok) return { ok: false, code: "invalid_paste", errors: parsed.errors };
  return saveReplacement(store, parsed.plan, replacing);
}

/** Saves an exported plan, with the same meaning of `replacing` as `createPlan`. */
export async function importPlan(
  store: PlanStore,
  text: string,
  replacing: PlanVersion | null,
): Promise<ImportOutcome> {
  const decoded = decodeSnapshot(text);
  if (!decoded.ok) return { ok: false, code: "invalid_snapshot", errors: decoded.errors };
  return saveReplacement(store, decoded.plan, replacing);
}

/**
 * Saves a changed copy of a loaded plan as its next revision. The copy keeps
 * the id and revision it was loaded with, which name the base of the edit.
 */
export async function saveEdit(store: PlanStore, edited: Plan): Promise<EditOutcome> {
  const next: Plan = { ...edited, revision: edited.revision + 1 };
  const errors = validatePlan(next);
  if (errors.length > 0) return { ok: false, code: "invalid_plan", errors };
  const outcome = await store.save(next, versionOf(edited));
  return outcome.ok ? { ok: true, plan: next } : outcome;
}

/**
 * Exports an edit that could not be saved, so that a full disk or a second tab
 * does not cost the organizer their work. The file has the revision that the
 * save would have had; the saved one already means something else.
 */
export function exportEdit(edited: Plan): ExportEditOutcome {
  const next: Plan = { ...edited, revision: edited.revision + 1 };
  const errors = validatePlan(next);
  return errors.length > 0 ? { ok: false, code: "invalid_plan", errors } : { ok: true, text: encodeSnapshot(next) };
}

/** Exports what is stored, so the file never holds an edit that was not saved. */
export async function exportPlan(store: PlanStore): Promise<ExportOutcome> {
  const loaded = await store.load();
  if (!loaded.ok) return loaded;
  if (loaded.plan === null) return { ok: false, code: "nothing_saved" };
  return { ok: true, text: encodeSnapshot(loaded.plan) };
}

async function saveReplacement(store: PlanStore, plan: Plan, replacing: PlanVersion | null): Promise<ReplaceOutcome> {
  // Going back to an older copy of the same plan must not reuse a revision that another tab may still hold.
  const revision = replacing?.planId === plan.id ? Math.max(plan.revision, replacing.revision + 1) : plan.revision;
  const next: Plan = { ...plan, revision };
  const outcome = await store.save(next, replacing);
  if (outcome.ok) return { ok: true, plan: next };
  if (outcome.code === "storage_failed") return outcome;
  return { ok: false, code: "replacement_not_confirmed", stored: outcome.stored };
}

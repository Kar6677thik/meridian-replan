import { checkSchedule, type ScheduleViolation } from "../domain/check-schedule.ts";
import type { Assignment, Minute, Plan, Task } from "../domain/plan.ts";
import { restoreChoices, scheduleOf, withSchedule } from "../domain/proposal.ts";
import { type PlanDiagnostic, validatePlan } from "../domain/validate.ts";
import { type RepairStore, type StaleRevision, type StorageFailure, versionOf } from "./plan-store.ts";
import type { RepairProposal } from "./repair-preview.ts";
import type { DefectiveSuggestion } from "./repair-search.ts";
import type { Invalid, Saved } from "./saved-plan.ts";

export interface DeadlineNotConfirmed {
  readonly ok: false;
  readonly code: "deadline_not_confirmed";
  /** The deadline the proposal needs. Pass it back once the organizer agrees; null if it needs none. */
  readonly newDeadline: Minute | null;
}

export type ApplyOutcome =
  | Saved
  | DeadlineNotConfirmed
  | DefectiveSuggestion
  | Invalid<"invalid_plan", PlanDiagnostic>
  | StaleRevision
  | StorageFailure;

export interface Undone extends Saved {
  /**
   * Why the restored places cannot be carried out as they are, if they cannot.
   * They are the organizer's earlier wishes again, and may need another repair.
   */
  readonly conflicts: readonly ScheduleViolation[];
}

export type UndoOutcome =
  | Undone
  | { readonly ok: false; readonly code: "nothing_to_undo" }
  | Invalid<"invalid_plan", PlanDiagnostic>
  | StaleRevision
  | StorageFailure;

/**
 * Accepts a proposal: its places become the plan's next revision in one atomic
 * save, which also remembers the plan it replaces. A proposal for any version
 * but the stored one is refused. `agreedDeadline` is the new deadline that the
 * organizer agreed to, or null when they were not asked to move it.
 */
export async function applyRepair(
  store: RepairStore,
  { plan, schedule, newDeadline }: RepairProposal,
  agreedDeadline: Minute | null,
): Promise<ApplyOutcome> {
  if (agreedDeadline !== newDeadline) return { ok: false, code: "deadline_not_confirmed", newDeadline };
  // Checked again, because this is the last step before a suggestion becomes a commitment.
  const { violations } = checkSchedule(plan, schedule);
  if (violations.length > 0) return { ok: false, code: "defective_suggestion", violations };
  const next: Plan = { ...withSchedule(plan, schedule), revision: plan.revision + 1 };
  const errors = validatePlan(next);
  if (errors.length > 0) return { ok: false, code: "invalid_plan", errors };
  const outcome = await store.save(next, versionOf(plan), "remember");
  return outcome.ok ? { ok: true, plan: next } : outcome;
}

/** A task whose place or pin an undo would change. */
export interface UndoneTask {
  readonly taskId: string;
  readonly title: string;
  readonly from: Assignment | null;
  readonly to: Assignment | null;
  /** `lost` is a pin that was set after the repair, because no repair ever sets one. */
  readonly pin: "lost" | "restored" | null;
}

/** Everything an undo would change, so that the organizer can agree to exactly that. */
export interface UndoPreview {
  readonly ok: true;
  /** The plan that the undo would save. */
  readonly plan: Plan;
  /** Null when the deadline stays. */
  readonly deadline: { readonly from: Minute; readonly to: Minute } | null;
  readonly tasks: readonly UndoneTask[];
  readonly conflicts: readonly ScheduleViolation[];
}

export type UndoPreviewOutcome = UndoPreview | Exclude<UndoOutcome, Undone | StaleRevision>;

/** Works out what taking back the last accepted repair would do to the current plan. It saves nothing. */
export async function previewUndo(store: RepairStore, current: Plan): Promise<UndoPreviewOutcome> {
  const loaded = await store.loadBeforeRepair();
  if (!loaded.ok) return loaded;
  if (loaded.plan === null || loaded.plan.id !== current.id) return { ok: false, code: "nothing_to_undo" };
  const next: Plan = { ...restoreChoices(current, loaded.plan), revision: current.revision + 1 };
  const errors = validatePlan(next);
  if (errors.length > 0) return { ok: false, code: "invalid_plan", errors };
  return {
    ok: true,
    plan: next,
    deadline: current.deadline === next.deadline ? null : { from: current.deadline, to: next.deadline },
    tasks: current.tasks.flatMap((task, index) => compareTask(task, next.tasks[index] ?? task)),
    conflicts: checkSchedule(next, scheduleOf(next)).violations,
  };
}

function compareTask({ id, title, assignment: from, status }: Task, restored: Task): readonly UndoneTask[] {
  const { assignment: to } = restored;
  const isMoved = from?.start !== to?.start || from?.bundleId !== to?.bundleId;
  if (!isMoved && status === restored.status) return [];
  const pin = status === restored.status ? null : status === "pinned" ? "lost" : "restored";
  return [{ taskId: id, title, from, to, pin }];
}

/**
 * Takes back the last accepted repair. The earlier places, pins, omissions and
 * deadline return; the current time and all recorded work stay as they are now.
 * If the two cannot both be true, nothing is saved.
 */
export async function undoRepair(store: RepairStore, current: Plan): Promise<UndoOutcome> {
  const preview = await previewUndo(store, current);
  if (!preview.ok) return preview;
  const { plan, conflicts } = preview;
  const outcome = await store.save(plan, versionOf(current), "forget");
  return outcome.ok ? { ok: true, plan, conflicts } : outcome;
}

import type { Bundle, Plan, Task } from "../domain/plan.ts";
import { hasStarted } from "../domain/schedule.ts";
import { encodeSnapshot } from "../domain/snapshot.ts";
import { type PlanDiagnostic, type PlanProblem, validatePlan } from "../domain/validate.ts";

/** Far above any real name, and short enough that a full plan always fits in a plan file. */
export const MAX_NAME_CHARS = 200;

export type EditProblem =
  | PlanProblem
  | "unknown_task"
  | "name_too_long"
  | "only_one_bundle"
  | "bundle_in_use"
  | "resource_in_use"
  | "not_placed"
  | "outside_session"
  | "task_pinned"
  | "already_started"
  | "already_finished"
  | "already_over"
  | "not_started"
  | "in_the_future"
  | "already_blocked";

export interface EditRefused {
  readonly ok: false;
  readonly code: EditProblem;
  readonly message: string;
}

/**
 * An edit never touches the plan it was given. It is refused when it makes no
 * sense by itself. What it means for the rest of the plan, such as an overlap,
 * is not a refusal: `nextDecisions` lists that for the organizer.
 */
export type EditResult = { readonly ok: true; readonly plan: Plan } | EditRefused;

export function refuse(code: EditProblem, message: string): EditRefused {
  return { ok: false, code, message };
}

/** Accepts the plan unless the plan rules report one of the named problems, in which case their words are used. */
export function acceptUnless(plan: Plan, codes: readonly PlanProblem[]): EditResult {
  return refuseFirst(plan, validatePlan(plan), codes);
}

/** Like `acceptUnless`, but ignores what was already wrong before the edit. */
export function acceptUnlessNew(before: Plan, after: Plan, codes: readonly PlanProblem[]): EditResult {
  const known = new Set(validatePlan(before).map(({ message }) => message));
  const caused = validatePlan(after).filter(({ message }) => !known.has(message));
  return refuseFirst(after, caused, codes);
}

function refuseFirst(plan: Plan, found: readonly PlanDiagnostic[], codes: readonly PlanProblem[]): EditResult {
  const problem = found.find(({ code }) => codes.includes(code));
  return problem === undefined ? { ok: true, plan } : refuse(problem.code, problem.message);
}

/** Replaces one task with a changed copy, or passes on why the change is refused. */
export function changeTask(plan: Plan, taskId: string, change: (task: Task) => Task | EditRefused): EditResult {
  const task = plan.tasks.find(({ id }) => id === taskId);
  if (task === undefined) return refuse("unknown_task", "This task is no longer in the plan.");
  const changed = change(task);
  if ("code" in changed) return changed;
  return { ok: true, plan: { ...plan, tasks: plan.tasks.map((other) => (other === task ? changed : other)) } };
}

/** Names are stored without the spaces around them, and may not grow without limit. */
export function readName(text: string): string | EditRefused {
  const name = text.trim();
  if (name.length <= MAX_NAME_CHARS) return name;
  return refuse("name_too_long", `A name holds at most ${MAX_NAME_CHARS} characters; this one has ${name.length}.`);
}

export function bundleOf(task: Task, bundleId: string): Bundle | undefined {
  return task.bundles.find(({ id }) => id === bundleId);
}

export function refuseStarted(task: Task): EditRefused {
  return refuse("already_started", `"${task.title}" is ${task.status}, so its place is a recorded fact.`);
}

/** Why the place of a task may not change now, or null when it may. */
export function whyFixed(task: Task): EditRefused | null {
  if (hasStarted(task)) return refuseStarted(task);
  if (task.status === "pinned") return refuse("task_pinned", `"${task.title}" is pinned. Unpin it first.`);
  return null;
}

/** The first of `prefix1`, `prefix2`, … that is not taken. `digits` pads the number, as pasted ids do. */
export function freeId(prefix: string, taken: readonly { readonly id: string }[], digits = 1): string {
  const ids = new Set(taken.map(({ id }) => id));
  let number = taken.length + 1;
  const name = (): string => `${prefix}${String(number).padStart(digits, "0")}`;
  while (ids.has(name())) number += 1;
  return name();
}

/** Compares contents, so an edit that was reversed by hand leaves nothing to save. */
export function hasUnsavedChanges(saved: Plan, draft: Plan): boolean {
  return saved !== draft && encodeSnapshot(saved) !== encodeSnapshot(draft);
}

/** The tasks that are new or differ from the saved plan in any field. */
export function unsavedTaskIds(saved: Plan, draft: Plan): ReadonlySet<string> {
  const before = new Map(saved.tasks.map((task) => [task.id, task]));
  const changed = draft.tasks.filter((task) => {
    const old = before.get(task.id);
    return (
      old === undefined ||
      hasUnsavedChanges({ ...saved, resources: [], tasks: [old] }, { ...saved, resources: [], tasks: [task] })
    );
  });
  return new Set(changed.map(({ id }) => id));
}

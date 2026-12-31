import { checkSchedule, type ScheduleProblem, type ScheduleViolation } from "../domain/check-schedule.ts";
import type { Plan, Task } from "../domain/plan.ts";
import { bindingPredecessorIds, requiredTaskIds } from "../domain/schedule.ts";
import { type PlanProblem, validatePlan } from "../domain/validate.ts";

export interface Decision {
  /**
   * `invalid` stops the plan from being saved. `unplaced` is required work
   * without a time, `broken` a place that cannot work, and `optional` work that
   * may stay out but should not be forgotten.
   */
  readonly kind: "invalid" | "unplaced" | "broken" | "optional";
  readonly code: PlanProblem | ScheduleProblem | "not_placed" | "pin_passed";
  /** The task to go to, or null when the plan as a whole is at fault. */
  readonly taskId: string | null;
  readonly message: string;
}

/**
 * What needs the organizer, most pressing first: what keeps the plan from being
 * saved, required work without a time, places that break a rule (soonest
 * first), and optional work without a time.
 */
export function nextDecisions(plan: Plan): readonly Decision[] {
  const required = requiredTaskIds(plan);
  const invalid = validatePlan(plan).map(({ code, taskId, message }): Decision => {
    return { kind: "invalid", code, taskId, message };
  });
  // Started work without a place is already reported as invalid.
  const unplaced = plan.tasks.filter((task) => task.assignment === null && task.status === "planned");
  return [
    ...invalid,
    ...unplaced.filter(({ id }) => required.has(id)).map((task) => askForPlace(plan, task, required)),
    ...brokenRules(plan, required),
    ...unplaced
      .filter(({ id }) => !required.has(id))
      .map((task): Decision => {
        const message = `"${task.title}" is optional and has no time yet. Place it, or leave it out.`;
        return { kind: "optional", code: "not_placed", taskId: task.id, message };
      }),
  ];
}

/**
 * How many of the decisions a repair could take: places that cannot work, such
 * as overlaps, overruns and pins that have passed. None while the plan is
 * invalid, because a repair needs facts that can all be true.
 */
export function countRepairable(decisions: readonly Decision[]): number {
  if (decisions.some(({ kind }) => kind === "invalid")) return 0;
  return decisions.filter(({ kind }) => kind === "broken").length;
}

function askForPlace(plan: Plan, task: Task, required: ReadonlySet<string>): Decision {
  // Optional work becomes required when something required waits for it, which is easy to overlook.
  const waiting = plan.tasks.filter(
    (other) => required.has(other.id) && bindingPredecessorIds(other).includes(task.id),
  );
  const reason = task.mandatory
    ? ""
    : `, and ${waiting.map(({ title }) => `"${title}"`).join(", ")} cannot go without it`;
  return {
    kind: "unplaced",
    code: "not_placed",
    taskId: task.id,
    message: `"${task.title}" has no time yet${reason}.`,
  };
}

function brokenRules(plan: Plan, required: ReadonlySet<string>): readonly Decision[] {
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const startOf = ({ taskId }: ScheduleViolation): number => byId.get(taskId)?.assignment?.start ?? 0;
  const schedule = plan.tasks.map(({ id, assignment }) => ({ taskId: id, assignment }));
  return checkSchedule(plan, schedule)
    .violations.filter((violation) => !isListedElsewhere(violation, byId, required))
    .toSorted((a, b) => startOf(a) - startOf(b))
    .map(({ code, taskId, message }): Decision => {
      const task = byId.get(taskId);
      if (code === "starts_before_now" && task?.status === "pinned") {
        const words = `"${task.title}" is pinned to a time that has passed. Record that it started, or unpin and move it.`;
        return { kind: "broken", code: "pin_passed", taskId, message: words };
      }
      return { kind: "broken", code, taskId, message };
    });
}

/** The checker judges a whole schedule, so it repeats some of what the plan rules and the unplaced tasks already say. */
function isListedElsewhere(
  { code, taskId, otherTaskId }: ScheduleViolation,
  byId: ReadonlyMap<string, Task>,
  required: ReadonlySet<string>,
): boolean {
  const statusOf = (id: string | null) => byId.get(id ?? "")?.status;
  switch (code) {
    case "required_task_omitted":
    case "unknown_bundle":
    case "invalid_start":
      return true;
    case "predecessor_omitted":
      return otherTaskId !== null && required.has(otherTaskId);
    case "double_booked":
      return statusOf(taskId) !== "planned" && statusOf(otherTaskId) !== "planned";
    case "blocked_time_used":
      return statusOf(taskId) === "pinned";
    default:
      return false;
  }
}

import { isWholeNumberIn, MAX_HORIZON_MINUTES, MAX_NOW, type Minute, overlaps, type Plan, type Task } from "./plan.ts";
import { validatePlan } from "./validate.ts";

export interface LateTask {
  readonly taskId: string;
  /** How much longer the task takes than the plan says now. */
  readonly minutes: number;
}

/** What the organizer saw happen. Nothing in it is a wish, except the pins they agree to give up. */
export interface DelayReport {
  readonly now: Minute;
  /** Empty when only time has passed. */
  readonly late: readonly LateTask[];
  /** Pins the organizer explicitly releases. They become ordinary planned work at the same place. */
  readonly releasedPinIds: readonly string[];
}

export type DelayProblem =
  | "invalid_time"
  | "time_went_back"
  | "deadline_passed"
  | "invalid_minutes"
  | "unknown_task"
  | "repeated_task"
  | "task_not_running"
  | "task_not_pinned"
  | "task_too_long"
  | "task_should_be_over"
  | "nothing_reported";

export interface DelayError {
  readonly code: DelayProblem;
  /** The task to show the message against, if there is one. */
  readonly taskId: string | null;
  readonly message: string;
}

/** A pinned task on a resource that late running work still holds. */
export interface PinInTheWay {
  readonly pinnedTaskId: string;
  readonly runningTaskId: string;
  readonly resourceId: string;
  readonly message: string;
}

export type DelayOutcome =
  | { readonly ok: true; readonly plan: Plan }
  | { readonly ok: false; readonly code: "invalid_report"; readonly errors: readonly DelayError[] }
  /** Both cannot be true at once. The organizer may repeat the report and release these pins. */
  | { readonly ok: false; readonly code: "pins_in_the_way"; readonly pins: readonly PinInTheWay[] };

/**
 * Writes a delay into a valid plan as fact, before anything is planned: the
 * current time moves on and late running work takes longer. No start and no
 * finished task ever changes, and a pin is released only if the report says so.
 */
export function reportDelay(plan: Plan, report: DelayReport): DelayOutcome {
  if (validatePlan(plan).length > 0) throw new Error("A delay can only be reported for a valid plan.");
  const errors = [...checkTime(plan, report), ...checkTasks(plan, report)];
  if (errors.length > 0) return { ok: false, code: "invalid_report", errors };

  const minutesLate = new Map(report.late.map(({ taskId, minutes }) => [taskId, minutes]));
  const next: Plan = {
    ...plan,
    now: report.now,
    tasks: plan.tasks.map((task): Task => {
      if (report.releasedPinIds.includes(task.id)) return { ...task, status: "planned" };
      return { ...task, durationMinutes: task.durationMinutes + (minutesLate.get(task.id) ?? 0) };
    }),
  };
  const impossible = checkRunningTasks(next);
  if (impossible.length > 0) return { ok: false, code: "invalid_report", errors: impossible };
  const pins = pinsInTheWay(next);
  if (pins.length > 0) return { ok: false, code: "pins_in_the_way", pins };
  if (validatePlan(next).length > 0) throw new Error("A checked delay report made the plan invalid.");
  return { ok: true, plan: next };
}

function checkTime(plan: Plan, { now, late, releasedPinIds }: DelayReport): readonly DelayError[] {
  const refuse = (code: DelayProblem, message: string): readonly DelayError[] => [{ code, taskId: null, message }];
  if (!isWholeNumberIn(now, 0, MAX_NOW)) {
    return refuse("invalid_time", `The current time must be a whole minute from 0 to ${MAX_NOW}.`);
  }
  if (now < plan.now) return refuse("time_went_back", "The reported time is earlier than the plan's current time.");
  if (now > plan.deadline) {
    return refuse("deadline_passed", "The deadline has passed. Move the deadline before you plan on.");
  }
  if (now === plan.now && late.length === 0 && releasedPinIds.length === 0) {
    return refuse("nothing_reported", "The report changes nothing: no time has passed and no task is late.");
  }
  return [];
}

function checkTasks(plan: Plan, { late, releasedPinIds }: DelayReport): readonly DelayError[] {
  const errors: DelayError[] = [];
  const seen = new Set<string>();
  const find = (taskId: string): Task | undefined => {
    const task = plan.tasks.find(({ id }) => id === taskId);
    if (task === undefined) {
      errors.push({ code: "unknown_task", taskId, message: `The plan has no task "${taskId}".` });
    } else if (seen.has(taskId)) {
      errors.push({ code: "repeated_task", taskId, message: `"${task.title}" is reported more than once.` });
    }
    seen.add(taskId);
    return task;
  };
  for (const { taskId, minutes } of late) {
    const task = find(taskId);
    if (task === undefined) continue;
    if (task.status !== "running") {
      const message = `"${task.title}" is ${task.status}. Only running work can be late.`;
      errors.push({ code: "task_not_running", taskId, message });
    }
    if (!isWholeNumberIn(minutes, 1, MAX_HORIZON_MINUTES)) {
      const message = `"${task.title}" can be late by a whole number of minutes from 1 to ${MAX_HORIZON_MINUTES}.`;
      errors.push({ code: "invalid_minutes", taskId, message });
    }
  }
  for (const taskId of releasedPinIds) {
    const task = find(taskId);
    if (task === undefined || task.status === "pinned") continue;
    errors.push({ code: "task_not_pinned", taskId, message: `"${task.title}" has no pin to release.` });
  }
  return errors;
}

/** Running work has to be able to run at the new time, or its resource would look free. */
function checkRunningTasks({ now, tasks }: Plan): readonly DelayError[] {
  return tasks.flatMap((task): readonly DelayError[] => {
    if (task.status !== "running" || task.assignment === null) return [];
    if (task.durationMinutes > MAX_HORIZON_MINUTES) {
      const message = `"${task.title}" would take more than ${MAX_HORIZON_MINUTES} minutes in total.`;
      return [{ code: "task_too_long", taskId: task.id, message }];
    }
    const end = task.assignment.start + task.durationMinutes;
    if (end > now) return [];
    const missing = now - end + 1;
    const message = `"${task.title}" should be over by now. Mark it finished, or report it at least ${missing} more minute${missing === 1 ? "" : "s"} late.`;
    return [{ code: "task_should_be_over", taskId: task.id, message }];
  });
}

function pinsInTheWay({ resources, tasks }: Plan): readonly PinInTheWay[] {
  const placed = tasks.flatMap((task) => {
    const { assignment, bundles, durationMinutes, status } = task;
    if (assignment === null || (status !== "running" && status !== "pinned")) return [];
    const resourceIds = bundles.find(({ id }) => id === assignment.bundleId)?.resourceIds ?? [];
    return [{ task, resourceIds, time: { start: assignment.start, end: assignment.start + durationMinutes } }];
  });
  const running = placed.filter(({ task }) => task.status === "running");
  const pinned = placed.filter(({ task }) => task.status === "pinned");
  return pinned.flatMap((pin) =>
    running.flatMap((late): readonly PinInTheWay[] => {
      const shared = resources.find(({ id }) => pin.resourceIds.includes(id) && late.resourceIds.includes(id));
      if (shared === undefined || !overlaps(pin.time, late.time)) return [];
      const message = `"${pin.task.title}" is pinned to a time when "${late.task.title}" still needs "${shared.name}".`;
      return [{ pinnedTaskId: pin.task.id, runningTaskId: late.task.id, resourceId: shared.id, message }];
    }),
  );
}

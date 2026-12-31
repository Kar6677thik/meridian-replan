import type { Assignment, Plan, Task } from "./plan.ts";
import type { Schedule } from "./schedule.ts";

// This file shares no logic with the search, so that one mistake cannot hide in both.
// It walks minute by minute on purpose: slow, and easy to see that it is right.

export type ScheduleProblem =
  | "unknown_task"
  | "repeated_task"
  | "unlisted_task"
  | "required_task_omitted"
  | "predecessor_omitted"
  | "unknown_bundle"
  | "invalid_start"
  | "fixed_task_moved"
  | "starts_before_now"
  | "ends_after_deadline"
  | "starts_before_predecessor_ends"
  | "blocked_time_used"
  | "double_booked";

export interface ScheduleViolation {
  readonly code: ScheduleProblem;
  readonly taskId: string;
  /** The other task in the conflict, if there is one. */
  readonly otherTaskId: string | null;
  readonly message: string;
}

export interface ScheduleReport {
  /** Empty exactly when the schedule is legal. */
  readonly violations: readonly ScheduleViolation[];
  /** Tasks the schedule leaves out, in the plan's order. */
  readonly omittedTaskIds: readonly string[];
}

type Report = (code: ScheduleProblem, taskId: string, message: string, otherTaskId?: string) => void;

/** Finds every way a candidate schedule breaks a valid plan, whoever produced it. */
export function checkSchedule(plan: Plan, schedule: Schedule): ScheduleReport {
  const violations: ScheduleViolation[] = [];
  const report: Report = (code, taskId, message, otherTaskId) => {
    violations.push({ code, taskId, message, otherTaskId: otherTaskId ?? null });
  };

  const places = readPlaces(plan, schedule, report);
  for (const task of plan.tasks) {
    const place = places.get(task.id);
    if (place === null) checkOmission(task, report);
    if (place) checkPlace(plan, task, place, places, report);
  }
  checkOccupancy(plan, places, report);
  return {
    violations,
    omittedTaskIds: plan.tasks.filter((task) => places.get(task.id) === null).map((task) => task.id),
  };
}

/** Keeps only places that can be reasoned about; the rest are reported and then ignored. */
function readPlaces(plan: Plan, schedule: Schedule, report: Report): ReadonlyMap<string, Assignment | null> {
  const places = new Map<string, Assignment | null>();
  const listed = new Set<string>();
  for (const { taskId, assignment } of schedule) {
    const task = plan.tasks.find((candidate) => candidate.id === taskId);
    if (task === undefined) {
      report("unknown_task", taskId, `The schedule lists "${taskId}", which is not in the plan.`);
      continue;
    }
    if (listed.has(taskId)) {
      report("repeated_task", taskId, `The schedule lists "${task.title}" more than once.`);
      continue;
    }
    listed.add(taskId);
    if (assignment !== null && !Number.isSafeInteger(assignment.start)) {
      report("invalid_start", taskId, `"${task.title}" does not start on a whole minute.`);
    } else if (assignment !== null && !task.bundles.some((bundle) => bundle.id === assignment.bundleId)) {
      report("unknown_bundle", taskId, `"${task.title}" is placed on an alternative it does not have.`);
    } else {
      places.set(taskId, assignment);
    }
  }
  for (const task of plan.tasks) {
    if (!listed.has(task.id)) {
      report("unlisted_task", task.id, `The schedule does not say what happens to "${task.title}".`);
    }
  }
  return places;
}

function checkOmission(task: Task, report: Report): void {
  if (task.mandatory || task.status === "running" || task.status === "finished") {
    report("required_task_omitted", task.id, `"${task.title}" has to be kept.`);
  }
}

function checkPlace(
  plan: Plan,
  task: Task,
  place: Assignment,
  places: ReadonlyMap<string, Assignment | null>,
  report: Report,
): void {
  const started = task.status === "running" || task.status === "finished";
  if (
    task.status !== "planned" &&
    (place.start !== task.assignment?.start || place.bundleId !== task.assignment.bundleId)
  ) {
    report("fixed_task_moved", task.id, `"${task.title}" is ${task.status}, so its place cannot change.`);
  }
  if (!started && place.start < plan.now) {
    report("starts_before_now", task.id, `"${task.title}" would start in the past.`);
  }
  if (place.start + task.durationMinutes > plan.deadline) {
    report("ends_after_deadline", task.id, `"${task.title}" would end after the deadline.`);
  }
  // What a started task waited for no longer matters: it is running or done.
  if (started) return;
  for (const before of plan.tasks) {
    if (!task.predecessorIds.includes(before.id)) continue;
    const earlier = places.get(before.id);
    if (earlier === null) {
      report(
        "predecessor_omitted",
        task.id,
        `"${task.title}" is kept without "${before.title}", which it waits for.`,
        before.id,
      );
    }
    if (earlier && place.start < earlier.start + before.durationMinutes) {
      report(
        "starts_before_predecessor_ends",
        task.id,
        `"${task.title}" would start before "${before.title}" ends.`,
        before.id,
      );
    }
  }
}

/** Writes every occupied minute of every resource into a table and reports what is written twice. */
function checkOccupancy(plan: Plan, places: ReadonlyMap<string, Assignment | null>, report: Report): void {
  const reported = new Set<string>();
  const once = (key: readonly string[], say: () => void): void => {
    const text = JSON.stringify(key);
    if (!reported.has(text)) say();
    reported.add(text);
  };
  for (const resource of plan.resources) {
    const holders = new Map<number, Task>();
    for (const task of plan.tasks) {
      const place = places.get(task.id);
      const bundle = task.bundles.find((candidate) => candidate.id === place?.bundleId);
      if (!place || !bundle?.resourceIds.includes(resource.id)) continue;
      const future = task.status === "planned" || task.status === "pinned";
      // Counts minutes of work, not clock minutes: a start near 2^53 would absorb `+ 1` and never end the loop.
      for (let worked = 0; worked < task.durationMinutes; worked += 1) {
        const minute = place.start + worked;
        if (future && resource.blocked.some(({ start, end }) => start <= minute && minute < end)) {
          once(["blocked", task.id, resource.id], () =>
            report("blocked_time_used", task.id, `"${task.title}" would use "${resource.name}" while it is blocked.`),
          );
        }
        const holder = holders.get(minute);
        if (holder !== undefined && holder !== task) {
          once(["double", holder.id, task.id], () =>
            report(
              "double_booked",
              task.id,
              `"${task.title}" and "${holder.title}" would hold "${resource.name}" at the same time.`,
              holder.id,
            ),
          );
        }
        holders.set(minute, task);
      }
    }
  }
}

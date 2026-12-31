import {
  type Assignment,
  isWholeNumberIn,
  MAX_HORIZON_MINUTES,
  type Minute,
  type Plan,
  type Task,
} from "../domain/plan.ts";
import { hasStarted } from "../domain/schedule.ts";
import {
  acceptUnlessNew,
  bundleOf,
  changeTask,
  type EditRefused,
  type EditResult,
  refuse,
  refuseStarted,
  whyFixed,
} from "./edit-result.ts";

/**
 * Gives a task a start and an alternative. It may overlap other work or run
 * past the deadline, because the organizer may need two steps to swap tasks,
 * but it starts within the session.
 */
export function placeTask(plan: Plan, taskId: string, place: Assignment): EditResult {
  return changeTask(plan, taskId, (task) => whyFixed(task) ?? putAt(plan, task, place));
}

/**
 * Moves a task by some minutes, stopping at the current time and at the
 * deadline. A task without a place is put at the current time first, whichever
 * way it was pushed.
 */
export function moveTask(plan: Plan, taskId: string, minutes: number): EditResult {
  return changeTask(plan, taskId, (task) => {
    const fixed = whyFixed(task);
    if (fixed !== null) return fixed;
    const { assignment } = task;
    if (assignment === null) {
      const [first] = task.bundles;
      return putAt(plan, task, { start: plan.now, bundleId: first?.id ?? "" });
    }
    const start = Math.max(plan.now, Math.min(plan.deadline, assignment.start + minutes));
    // Also refuses a push the other way, such as "earlier" for work that is already overdue.
    if (Math.sign(start - assignment.start) !== Math.sign(minutes)) return outsideSession(task);
    return putAt(plan, task, { ...assignment, start });
  });
}

/** Moves a placed task to its next alternative at the same time, and from the last one back to the first. */
export function switchBundle(plan: Plan, taskId: string): EditResult {
  return changeTask(plan, taskId, (task) => {
    const fixed = whyFixed(task);
    if (fixed !== null) return fixed;
    const { assignment } = task;
    if (assignment === null) return notPlaced(task);
    if (task.bundles.length === 1) {
      return refuse("only_one_bundle", `"${task.title}" has only one alternative.`);
    }
    const current = task.bundles.findIndex(({ id }) => id === assignment.bundleId);
    const next = task.bundles[(current + 1) % task.bundles.length];
    return { ...task, assignment: { ...assignment, bundleId: next?.id ?? "" } };
  });
}

export function clearPlace(plan: Plan, taskId: string): EditResult {
  return changeTask(plan, taskId, (task) => {
    if (task.assignment === null) return notPlaced(task);
    return whyFixed(task) ?? { ...task, assignment: null };
  });
}

/** Fixes a task where it is. Two pins may not hold one resource at once, nor a pin a blocked one. */
export function pinTask(plan: Plan, taskId: string): EditResult {
  const changed = changeTask(plan, taskId, (task) => {
    if (hasStarted(task)) return refuseStarted(task);
    if (task.assignment === null) return notPlaced(task);
    if (task.assignment.start < plan.now) return outsideSession(task);
    return { ...task, status: "pinned" };
  });
  return changed.ok ? acceptUnlessNew(plan, changed.plan, ["fixed_overlap", "pin_on_blocked_time"]) : changed;
}

/** Lets a task move again. It keeps its place. */
export function unpinTask(plan: Plan, taskId: string): EditResult {
  return changeTask(plan, taskId, (task) => (hasStarted(task) ? refuseStarted(task) : { ...task, status: "planned" }));
}

/** Records that a task started. Its minutes are the current estimate, which must not have run out. */
export function recordRunning(plan: Plan, taskId: string, place: Assignment): EditResult {
  return changeTask(plan, taskId, (task) => {
    const wrong = whyNotRecorded(plan, task, place);
    if (wrong !== null) return wrong;
    if (place.start + task.durationMinutes <= plan.now) {
      return refuse(
        "already_over",
        `"${task.title}" should be over by now. Raise its minutes first, or record it as finished.`,
      );
    }
    return { ...task, status: "running", assignment: place };
  });
}

/** Records when a task really started and ended. The time between becomes its duration. */
export function recordFinished(plan: Plan, taskId: string, place: Assignment, end: Minute): EditResult {
  return changeTask(plan, taskId, (task) => {
    const wrong = whyNotRecorded(plan, task, place);
    if (wrong !== null) return wrong;
    if (end > plan.now) return inTheFuture(task, "end");
    const durationMinutes = end - place.start;
    if (!isWholeNumberIn(durationMinutes, 1, MAX_HORIZON_MINUTES)) {
      return refuse(
        "invalid_duration",
        `"${task.title}" must end from 1 to ${MAX_HORIZON_MINUTES} minutes after it started.`,
      );
    }
    return { ...task, status: "finished", assignment: place, durationMinutes };
  });
}

/** Takes back a start that was recorded by mistake. The task then has no place. */
export function markNotStarted(plan: Plan, taskId: string): EditResult {
  return changeTask(plan, taskId, (task) =>
    hasStarted(task)
      ? { ...task, status: "planned", assignment: null }
      : refuse("not_started", `"${task.title}" has not been recorded as started.`),
  );
}

function putAt(plan: Plan, task: Task, { start, bundleId }: Assignment): Task | EditRefused {
  if (!isWholeNumberIn(start, plan.now, plan.deadline)) return outsideSession(task);
  if (bundleOf(task, bundleId) === undefined) return unknownBundle(task);
  return { ...task, assignment: { start, bundleId } };
}

function whyNotRecorded(plan: Plan, task: Task, { start, bundleId }: Assignment): EditRefused | null {
  if (bundleOf(task, bundleId) === undefined) return unknownBundle(task);
  if (!isWholeNumberIn(start, 0, Number.MAX_SAFE_INTEGER)) {
    return refuse("invalid_time", `Say when "${task.title}" started.`);
  }
  return start > plan.now ? inTheFuture(task, "start") : null;
}

function inTheFuture(task: Task, edge: "start" | "end"): EditRefused {
  return refuse("in_the_future", `The recorded ${edge} of "${task.title}" is later than the plan's current time.`);
}

function outsideSession(task: Task): EditRefused {
  return refuse("outside_session", `"${task.title}" has to start between the current time and the deadline.`);
}

function notPlaced(task: Task): EditRefused {
  return refuse("not_placed", `"${task.title}" has no time yet. Place it first.`);
}

function unknownBundle(task: Task): EditRefused {
  return refuse("unknown_bundle", `"${task.title}" does not have this alternative.`);
}

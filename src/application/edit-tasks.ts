import type { Plan, Task } from "../domain/plan.ts";
import { hasStarted } from "../domain/schedule.ts";
import {
  acceptUnless,
  bundleOf,
  changeTask,
  type EditResult,
  freeId,
  readName,
  refuse,
  refuseStarted,
} from "./edit-result.ts";

/** Task ids are padded so that ordering by id is also ordering by age. */
const TASK_ID_DIGITS = 2;

export interface NewTask {
  readonly title: string;
  readonly durationMinutes: number;
  readonly resourceIds: readonly string[];
}

/** Adds a mandatory task with one alternative and no place, just as a pasted row would. */
export function addTask(plan: Plan, { title, durationMinutes, resourceIds }: NewTask): EditResult {
  const name = readName(title);
  if (typeof name !== "string") return name;
  const task: Task = {
    id: freeId("t", plan.tasks, TASK_ID_DIGITS),
    title: name,
    durationMinutes,
    predecessorIds: [],
    bundles: [{ id: "b1", resourceIds }],
    mandatory: true,
    value: null,
    assignment: null,
    status: "planned",
  };
  return acceptUnless({ ...plan, tasks: [...plan.tasks, task] }, [
    "too_many_tasks",
    "blank_name",
    "invalid_duration",
    "empty_bundle",
    "unknown_resource",
    "duplicate_bundle",
  ]);
}

/** Removes a task that has not started, and every dependency on it. */
export function removeTask(plan: Plan, taskId: string): EditResult {
  const task = plan.tasks.find(({ id }) => id === taskId);
  if (task === undefined) return refuse("unknown_task", "This task is no longer in the plan.");
  if (hasStarted(task)) return refuseStarted(task);
  const tasks = plan.tasks
    .filter((other) => other !== task)
    .map((other) => ({ ...other, predecessorIds: other.predecessorIds.filter((id) => id !== taskId) }));
  return { ok: true, plan: { ...plan, tasks } };
}

export function renameTask(plan: Plan, taskId: string, title: string): EditResult {
  const name = readName(title);
  if (typeof name !== "string") return name;
  const changed = changeTask(plan, taskId, (task) => ({ ...task, title: name }));
  return changed.ok ? acceptUnless(changed.plan, ["blank_name"]) : changed;
}

/** Changes an estimate. For a running task it is the new total, so it has to reach past the current time. */
export function setDuration(plan: Plan, taskId: string, durationMinutes: number): EditResult {
  const changed = changeTask(plan, taskId, (task) => {
    if (task.status === "finished") {
      return refuse("already_finished", `"${task.title}" is finished. Correct its recorded times instead.`);
    }
    const elapsed = task.status === "running" && task.assignment !== null ? plan.now - task.assignment.start : null;
    if (elapsed !== null && durationMinutes <= elapsed) {
      return refuse(
        "already_over",
        `"${task.title}" has already run for ${elapsed} minutes, so it needs more than that in total.`,
      );
    }
    return { ...task, durationMinutes };
  });
  return changed.ok ? acceptUnless(changed.plan, ["invalid_duration"]) : changed;
}

/** Marks a task as one that may be left out, at the cost of `value`. */
export function setOptional(plan: Plan, taskId: string, value: number): EditResult {
  const changed = changeTask(plan, taskId, (task) => ({ ...task, mandatory: false, value }));
  return changed.ok ? acceptUnless(changed.plan, ["invalid_value"]) : changed;
}

export function setMandatory(plan: Plan, taskId: string): EditResult {
  return changeTask(plan, taskId, (task) => ({ ...task, mandatory: true, value: null }));
}

/** Makes a task wait for another one. */
export function addDependency(plan: Plan, taskId: string, predecessorId: string): EditResult {
  const changed = changeTask(plan, taskId, (task) => ({
    ...task,
    predecessorIds: [...task.predecessorIds, predecessorId],
  }));
  return changed.ok
    ? acceptUnless(changed.plan, ["unknown_predecessor", "duplicate_predecessor", "dependency_cycle"])
    : changed;
}

export function removeDependency(plan: Plan, taskId: string, predecessorId: string): EditResult {
  return changeTask(plan, taskId, (task) => ({
    ...task,
    predecessorIds: task.predecessorIds.filter((id) => id !== predecessorId),
  }));
}

/** Adds one more way to staff a task: all the named resources together. */
export function addBundle(plan: Plan, taskId: string, resourceIds: readonly string[]): EditResult {
  const changed = changeTask(plan, taskId, (task) => ({
    ...task,
    bundles: [...task.bundles, { id: freeId("b", task.bundles), resourceIds }],
  }));
  return changed.ok ? acceptUnless(changed.plan, ["empty_bundle", "unknown_resource", "duplicate_bundle"]) : changed;
}

/** A bundle has no name besides its id, so this changes the id wherever the task uses it. */
export function renameBundle(plan: Plan, taskId: string, bundleId: string, newId: string): EditResult {
  const name = readName(newId);
  if (typeof name !== "string") return name;
  const changed = changeTask(plan, taskId, (task) => {
    if (bundleOf(task, bundleId) === undefined) return unknownBundle(task);
    return {
      ...task,
      bundles: task.bundles.map((bundle) => (bundle.id === bundleId ? { ...bundle, id: name } : bundle)),
      assignment: task.assignment?.bundleId === bundleId ? { ...task.assignment, bundleId: name } : task.assignment,
    };
  });
  return changed.ok ? acceptUnless(changed.plan, ["blank_id", "duplicate_id"]) : changed;
}

export function removeBundle(plan: Plan, taskId: string, bundleId: string): EditResult {
  return changeTask(plan, taskId, (task) => {
    if (bundleOf(task, bundleId) === undefined) return unknownBundle(task);
    if (task.bundles.length === 1) {
      return refuse("only_one_bundle", `"${task.title}" needs at least one alternative. Add another one first.`);
    }
    if (task.assignment?.bundleId === bundleId) {
      return refuse("bundle_in_use", `"${task.title}" is placed on this alternative. Move it to another one first.`);
    }
    return { ...task, bundles: task.bundles.filter(({ id }) => id !== bundleId) };
  });
}

function unknownBundle(task: Task) {
  return refuse("unknown_bundle", `"${task.title}" does not have this alternative.`);
}

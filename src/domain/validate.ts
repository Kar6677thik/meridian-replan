import {
  type Bundle,
  type Interval,
  isWholeNumberIn,
  MAX_HORIZON_MINUTES,
  MAX_NOW,
  MAX_RESOURCES,
  MAX_START,
  MAX_TASKS,
  MAX_VALUE,
  overlaps,
  type Plan,
  type Task,
} from "./plan.ts";

export type PlanProblem =
  | "blank_id"
  | "blank_name"
  | "invalid_revision"
  | "invalid_time"
  | "deadline_before_now"
  | "horizon_too_long"
  | "too_many_tasks"
  | "too_many_resources"
  | "duplicate_id"
  | "invalid_blocked_interval"
  | "invalid_duration"
  | "invalid_value"
  | "unknown_predecessor"
  | "duplicate_predecessor"
  | "dependency_cycle"
  | "no_bundles"
  | "empty_bundle"
  | "duplicate_bundle"
  | "unknown_resource"
  | "missing_assignment"
  | "unknown_bundle"
  | "status_contradicts_now"
  | "fixed_overlap"
  | "pin_on_blocked_time";

export interface PlanDiagnostic {
  readonly code: PlanProblem;
  /** Where in the plan, such as `tasks[2].bundles[0]`. */
  readonly path: string;
  readonly message: string;
  /** The task to show the message against, if there is one. */
  readonly taskId: string | null;
}

type Report = (code: PlanProblem, path: string, message: string, taskId?: string) => void;

/**
 * Finds everything that makes a plan unusable, in a stable order. An empty
 * result means every reference resolves and every fixed task can coexist; it
 * does not mean that a schedule exists.
 */
export function validatePlan(plan: Plan): readonly PlanDiagnostic[] {
  const found: PlanDiagnostic[] = [];
  const report: Report = (code, path, message, taskId) => {
    found.push({ code, path, message, taskId: taskId ?? null });
  };

  // Checked first and alone: the limits bound the work of everything below.
  if (plan.tasks.length > MAX_TASKS) {
    report("too_many_tasks", "tasks", `A plan holds at most ${MAX_TASKS} tasks; this one has ${plan.tasks.length}.`);
  }
  if (plan.resources.length > MAX_RESOURCES) {
    report(
      "too_many_resources",
      "resources",
      `A plan holds at most ${MAX_RESOURCES} resources; this one has ${plan.resources.length}.`,
    );
  }
  if (found.length > 0) return found;

  checkSession(plan, report);
  checkResources(plan, report);
  checkTasks(plan, report);
  checkCycles(plan.tasks, report);
  checkFixedTasks(plan, report);
  return found;
}

function checkSession(plan: Plan, report: Report): void {
  if (plan.id.trim() === "") report("blank_id", "id", "The plan has no id.");
  if (!isWholeNumberIn(plan.revision, 0, Number.MAX_SAFE_INTEGER)) {
    report("invalid_revision", "revision", "The revision must be a whole number from 0.");
  }
  const nowIsValid = isWholeNumberIn(plan.now, 0, MAX_NOW);
  if (!nowIsValid) report("invalid_time", "now", `The current time must be a whole minute from 0 to ${MAX_NOW}.`);
  if (!Number.isSafeInteger(plan.deadline)) {
    report("invalid_time", "deadline", "The deadline must be a whole minute.");
  } else if (nowIsValid && plan.deadline < plan.now) {
    report("deadline_before_now", "deadline", "The deadline has already passed.");
  } else if (nowIsValid && plan.deadline - plan.now > MAX_HORIZON_MINUTES) {
    report(
      "horizon_too_long",
      "deadline",
      `The deadline must be within ${MAX_HORIZON_MINUTES} minutes of the current time.`,
    );
  }
}

function checkResources(plan: Plan, report: Report): void {
  const seen = new Set<string>();
  plan.resources.forEach((resource, index) => {
    const path = `resources[${index}]`;
    checkId(resource.id, seen, path, report);
    if (resource.name.trim() === "") report("blank_name", `${path}.name`, "A resource has no name.");
    resource.blocked.forEach((interval, at) => {
      if (!isInterval(interval)) {
        report(
          "invalid_blocked_interval",
          `${path}.blocked[${at}]`,
          `A blocked time of "${resource.name}" must start at minute 0 or later and end after it starts.`,
        );
      }
    });
  });
}

function checkTasks(plan: Plan, report: Report): void {
  const taskIds = new Set(plan.tasks.map((task) => task.id));
  const resourceIds = new Set(plan.resources.map((resource) => resource.id));
  const seen = new Set<string>();
  plan.tasks.forEach((task, index) => {
    const path = `tasks[${index}]`;
    checkId(task.id, seen, path, report, task.id);
    if (task.title.trim() === "") report("blank_name", `${path}.title`, "A task has no title.", task.id);
    if (!isDuration(task.durationMinutes)) {
      report(
        "invalid_duration",
        `${path}.durationMinutes`,
        `"${task.title}" must take a whole number of minutes from 1 to ${MAX_HORIZON_MINUTES}.`,
        task.id,
      );
    }
    const valueIsValid = task.mandatory
      ? task.value === null
      : task.value !== null && isWholeNumberIn(task.value, 1, MAX_VALUE);
    if (!valueIsValid) {
      const rule = task.mandatory
        ? "is mandatory, so it takes no value"
        : `is optional, so it needs a whole-number value from 1 to ${MAX_VALUE}`;
      report("invalid_value", `${path}.value`, `"${task.title}" ${rule}.`, task.id);
    }
    checkPredecessors(task, path, taskIds, report);
    checkBundles(task, path, resourceIds, report);
  });
}

function checkPredecessors(task: Task, path: string, taskIds: ReadonlySet<string>, report: Report): void {
  const seen = new Set<string>();
  task.predecessorIds.forEach((id, at) => {
    const where = `${path}.predecessorIds[${at}]`;
    if (!taskIds.has(id)) {
      report("unknown_predecessor", where, `"${task.title}" waits for "${id}", which is not in the plan.`, task.id);
    }
    if (seen.has(id)) {
      report("duplicate_predecessor", where, `"${task.title}" lists "${id}" more than once.`, task.id);
    }
    seen.add(id);
  });
}

function checkBundles(task: Task, path: string, resourceIds: ReadonlySet<string>, report: Report): void {
  if (task.bundles.length === 0) {
    report("no_bundles", `${path}.bundles`, `"${task.title}" names no resource that can do it.`, task.id);
  }
  const ids = new Set<string>();
  const members = new Set<string>();
  task.bundles.forEach((bundle, at) => {
    const where = `${path}.bundles[${at}]`;
    checkId(bundle.id, ids, where, report, task.id);
    if (bundle.resourceIds.length === 0) {
      report("empty_bundle", where, `"${task.title}" has an alternative with no resources.`, task.id);
    }
    for (const id of bundle.resourceIds) {
      if (!resourceIds.has(id)) {
        report("unknown_resource", where, `"${task.title}" uses "${id}", which is not in the plan.`, task.id);
      }
    }
    const distinct = [...new Set(bundle.resourceIds)].sort();
    const key = JSON.stringify(distinct);
    if (distinct.length < bundle.resourceIds.length || members.has(key)) {
      report("duplicate_bundle", where, `"${task.title}" repeats a resource or a whole alternative.`, task.id);
    }
    members.add(key);
  });
  if (task.assignment !== null && !ids.has(task.assignment.bundleId)) {
    report(
      "unknown_bundle",
      `${path}.assignment.bundleId`,
      `"${task.title}" is placed on "${task.assignment.bundleId}", which is not one of its alternatives.`,
      task.id,
    );
  }
}

/** Reports a real loop through every task that waits for itself, without repeating tasks already shown. */
function checkCycles(tasks: readonly Task[], report: Report): void {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const shown = new Set<string>();
  tasks.forEach((task, index) => {
    if (shown.has(task.id)) return;
    const loop = shortestLoop(task, byId);
    if (loop === null) return;
    for (const member of loop) shown.add(member.id);
    report(
      "dependency_cycle",
      `tasks[${index}].predecessorIds`,
      `These tasks wait for each other: ${[...loop, task].map(({ title }) => `"${title}"`).join(" after ")}.`,
      task.id,
    );
  });
}

function shortestLoop(from: Task, byId: ReadonlyMap<string, Task>): readonly Task[] | null {
  const visited = new Set<string>();
  const paths: (readonly Task[])[] = [[from]];
  // The array grows while it is read, which makes this a breadth-first search.
  for (const path of paths) {
    for (const id of path.at(-1)?.predecessorIds ?? []) {
      if (id === from.id) return path;
      const next = byId.get(id);
      if (next === undefined || visited.has(id)) continue;
      visited.add(id);
      paths.push([...path, next]);
    }
  }
  return null;
}
interface FixedTask {
  readonly task: Task;
  readonly path: string;
  readonly occupied: Interval;
  readonly bundle: Bundle;
}

function checkFixedTasks(plan: Plan, report: Report): void {
  const fixed: FixedTask[] = [];
  plan.tasks.forEach((task, index) => {
    const path = `tasks[${index}]`;
    const { assignment, status } = task;
    if (assignment === null) {
      if (status !== "planned") {
        report("missing_assignment", `${path}.assignment`, `"${task.title}" is ${status} but has no place.`, task.id);
      }
      return;
    }
    // Checked for planned tasks too: the search adds up how far each one moves from here.
    if (!isWholeNumberIn(assignment.start, 0, MAX_START)) {
      const message = `"${task.title}" must start on a whole minute from 0 to ${MAX_START}.`;
      report("invalid_time", `${path}.assignment.start`, message, task.id);
      return;
    }
    if (status === "planned" || !isDuration(task.durationMinutes)) return;
    const occupied = { start: assignment.start, end: assignment.start + task.durationMinutes };
    if (status === "running" && !(occupied.start <= plan.now && plan.now < occupied.end)) {
      const message =
        occupied.start > plan.now
          ? `"${task.title}" is running but starts in the future.`
          : `"${task.title}" should be over by now. Mark it finished or extend its time.`;
      report("status_contradicts_now", path, message, task.id);
    }
    if (status === "finished" && occupied.end > plan.now) {
      report("status_contradicts_now", path, `"${task.title}" is finished but ends in the future.`, task.id);
    }
    const bundle = task.bundles.find((candidate) => candidate.id === assignment.bundleId);
    if (bundle !== undefined) fixed.push({ task, path, occupied, bundle });
  });

  const names = new Map(plan.resources.map((resource) => [resource.id, resource.name]));
  fixed.forEach((later, index) => {
    for (const earlier of fixed.slice(0, index)) {
      const shared = later.bundle.resourceIds.find((id) => earlier.bundle.resourceIds.includes(id));
      if (shared !== undefined && overlaps(earlier.occupied, later.occupied)) {
        report(
          "fixed_overlap",
          `${later.path}.assignment`,
          `"${later.task.title}" and "${earlier.task.title}" both hold "${names.get(shared) ?? shared}" at the same time.`,
          later.task.id,
        );
      }
    }
    // Work that really happened during a blocked time is a fact, so only pins are refused.
    if (later.task.status !== "pinned") return;
    const clash = plan.resources.find(
      (resource) =>
        later.bundle.resourceIds.includes(resource.id) &&
        resource.blocked.some((interval) => overlaps(interval, later.occupied)),
    );
    if (clash !== undefined) {
      report(
        "pin_on_blocked_time",
        `${later.path}.assignment`,
        `"${later.task.title}" is pinned while "${clash.name}" is unavailable.`,
        later.task.id,
      );
    }
  });
}

function checkId(id: string, seen: Set<string>, path: string, report: Report, taskId?: string): void {
  if (id.trim() === "") report("blank_id", `${path}.id`, "An id is blank.", taskId);
  if (seen.has(id)) report("duplicate_id", `${path}.id`, `The id "${id}" is used more than once.`, taskId);
  seen.add(id);
}

function isDuration(minutes: number): boolean {
  return isWholeNumberIn(minutes, 1, MAX_HORIZON_MINUTES);
}

function isInterval({ start, end }: Interval): boolean {
  return isWholeNumberIn(start, 0, Number.MAX_SAFE_INTEGER) && Number.isSafeInteger(end) && end > start;
}

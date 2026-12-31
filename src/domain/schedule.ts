import type { Assignment, Plan, Task } from "./plan.ts";

/** One line of a candidate schedule: a place, or null when the task is left out. */
export interface ScheduledTask {
  readonly taskId: string;
  readonly assignment: Assignment | null;
}

/** A complete candidate: every task of the plan is listed once, so an omission is never silent. */
export type Schedule = readonly ScheduledTask[];

/** Orders text by code units, so the order is the same on every device. */
export function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function hasStarted(task: Task): boolean {
  return task.status === "running" || task.status === "finished";
}

/** The predecessors that still bind. History cannot be undone, so a started task waits for nothing. */
export function bindingPredecessorIds(task: Task): readonly string[] {
  return hasStarted(task) ? [] : task.predecessorIds;
}

/** Every task that no legal schedule can leave out: mandatory and started work, and all it waits for. */
export function requiredTaskIds(plan: Plan): ReadonlySet<string> {
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const required = new Set(plan.tasks.filter((task) => task.mandatory || hasStarted(task)).map((task) => task.id));
  // A set visits members added during the loop, which closes it over ancestors.
  for (const id of required) {
    const task = byId.get(id);
    if (task === undefined) continue;
    for (const before of bindingPredecessorIds(task)) required.add(before);
  }
  return required;
}

/** The plan's tasks with every one after all that it waits for; ties keep the plan's order. */
export function inDependencyOrder(plan: Plan): readonly Task[] {
  const ordered: Task[] = [];
  const done = new Set<string>();
  while (ordered.length < plan.tasks.length) {
    const next = plan.tasks.find(
      (task) => !done.has(task.id) && bindingPredecessorIds(task).every((before) => done.has(before)),
    );
    if (next === undefined) throw new Error("The plan has a dependency cycle or an unknown predecessor.");
    ordered.push(next);
    done.add(next.id);
  }
  return ordered;
}

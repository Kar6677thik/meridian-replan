import type { Minute, Plan, Task } from "./plan.ts";
import { bindingPredecessorIds, inDependencyOrder } from "./schedule.ts";

export type ImpossibleReason =
  | "ends_after_deadline"
  | "chain_too_long"
  | "pin_in_the_past"
  | "pin_before_predecessor_ends"
  | "predecessor_impossible";

export interface ImpossibleTask {
  readonly taskId: string;
  readonly reason: ImpossibleReason;
  /** The predecessor behind the reason, if there is one. */
  readonly otherTaskId: string | null;
  readonly message: string;
}

/**
 * Tasks that cannot be kept even if every resource were free, found from the
 * earliest end of each dependency chain. One required task in this list proves
 * that the plan is infeasible, and names a cause a person can act on.
 */
export function impossibleTasks(plan: Plan): readonly ImpossibleTask[] {
  const earliestEnds = new Map<string, Minute>();
  const found = new Map<string, ImpossibleTask>();
  for (const task of inDependencyOrder(plan)) {
    const before = plan.tasks.filter((candidate) => bindingPredecessorIds(task).includes(candidate.id));
    const endOf = (candidate: Task): Minute => earliestEnds.get(candidate.id) ?? plan.now;
    const last = before.reduce<Task | null>((a, b) => (a !== null && endOf(a) >= endOf(b) ? a : b), null);
    const ready = Math.max(plan.now, last === null ? plan.now : endOf(last));
    const fixedStart = task.status === "planned" ? null : (task.assignment?.start ?? null);
    const end = (fixedStart ?? ready) + task.durationMinutes;
    earliestEnds.set(task.id, end);

    const report = (reason: ImpossibleReason, message: string, other: Task | null = null): void => {
      found.set(task.id, { taskId: task.id, reason, message, otherTaskId: other?.id ?? null });
    };
    const broken = before.find((candidate) => found.has(candidate.id));
    if (broken !== undefined) {
      report("predecessor_impossible", `"${task.title}" waits for "${broken.title}", which cannot be kept.`, broken);
    } else if (task.status === "pinned" && fixedStart !== null && fixedStart < plan.now) {
      report("pin_in_the_past", `"${task.title}" is pinned to a start that has passed.`);
    } else if (task.status === "pinned" && fixedStart !== null && fixedStart < ready) {
      report("pin_before_predecessor_ends", `"${task.title}" is pinned before "${last?.title ?? ""}" can end.`, last);
    } else if (end > plan.deadline && fixedStart !== null) {
      report("ends_after_deadline", `"${task.title}" is ${task.status} and ends after the deadline.`);
    } else if (end > plan.deadline) {
      report(
        "chain_too_long",
        `"${task.title}" and the work it waits for cannot end by the deadline, even with every resource free.`,
      );
    }
  }
  return [...found.values()];
}

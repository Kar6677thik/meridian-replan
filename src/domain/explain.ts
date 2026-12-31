import { type ImpossibleTask, impossibleTasks } from "./critical-path.ts";
import type { Objective, Placement } from "./objective.ts";
import { type Assignment, overlaps, type Plan, type Task } from "./plan.ts";
import { bindingPredecessorIds, requiredTaskIds } from "./schedule.ts";

export type ChangeReason =
  | "start_has_passed"
  | "ends_after_deadline"
  | "resource_blocked"
  | "waits_for_predecessor"
  | "successor_needs_it"
  | "resource_taken"
  | "no_reason_found";

/** A kept task that leaves its baseline place, and what stands in the way of that place now. */
export interface TaskChange {
  readonly taskId: string;
  readonly from: Assignment;
  readonly to: Assignment;
  readonly reason: ChangeReason;
  readonly otherTaskId: string | null;
  readonly message: string;
}

export type OmissionReason = "impossible" | "predecessor_omitted" | "no_room" | "no_room_found_yet";

export interface TaskOmission {
  readonly taskId: string;
  readonly reason: OmissionReason;
  readonly otherTaskId: string | null;
  readonly message: string;
}

export interface Explanation {
  /** The whole answer in plain words. */
  readonly summary: string;
  readonly changed: readonly TaskChange[];
  readonly omitted: readonly TaskOmission[];
  /** For `INFEASIBLE`: required tasks that could not be kept even with every resource free. May be empty. */
  readonly blockers: readonly ImpossibleTask[];
}

/** Describes a result from the plan and the numbers alone, so the words cannot claim more than the status does. */
export function explain(
  plan: Plan,
  status: "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "UNKNOWN",
  objective: Objective | null,
  nodesVisited: number,
): Explanation {
  if (objective === null) {
    const required = requiredTaskIds(plan);
    const blockers =
      status === "INFEASIBLE"
        ? impossibleTasks(plan).filter(
            ({ taskId, reason }) => required.has(taskId) && reason !== "predecessor_impossible",
          )
        : [];
    const summary =
      status === "INFEASIBLE"
        ? [
            "No legal plan exists: the work that has to be kept does not fit before the deadline.",
            ...blockers.map(({ message }) => message),
          ].join(" ")
        : `No plan was found in ${count(nodesVisited, "step")}. One may still exist, so the search can continue.`;
    return { summary, changed: [], omitted: [], blockers };
  }
  const changed = describeChanges(plan, objective.placements);
  const omitted = describeOmissions(plan, objective.omittedTaskIds, status === "OPTIMAL");
  const claim =
    status === "OPTIMAL"
      ? "This is the best legal plan."
      : `This plan is legal, but the search stopped after ${count(nodesVisited, "step")} and a better one may exist.`;
  const kept = `It changes ${count(objective.changedCount, "task")}, by ${count(objective.totalShiftMinutes, "minute")} in total, and leaves out ${count(omitted.length, "task")}.`;
  return { summary: `${claim} ${kept}`, changed, omitted, blockers: [] };
}

function describeChanges(plan: Plan, placements: readonly Placement[]): readonly TaskChange[] {
  const placed = new Map(placements.map((placement) => [placement.taskId, placement]));
  return plan.tasks.flatMap((task): readonly TaskChange[] => {
    const from = task.assignment;
    const to = placed.get(task.id);
    if (from === null || to === undefined) return [];
    if (from.start === to.start && from.bundleId === to.bundleId) return [];
    const { reason, other, because } = whyNot(plan, task, from, placed);
    return [
      {
        taskId: task.id,
        from,
        to: { start: to.start, bundleId: to.bundleId },
        reason,
        otherTaskId: other?.id ?? null,
        message: `"${task.title}" ${describeMove(from, to)} because ${because}.`,
      },
    ];
  });
}

function describeMove(from: Assignment, to: Assignment): string {
  const minutes = to.start - from.start;
  const move = minutes === 0 ? "" : `starts ${count(Math.abs(minutes), "minute")} ${minutes > 0 ? "later" : "earlier"}`;
  const switched = from.bundleId === to.bundleId ? "" : "uses another alternative";
  return [move, switched].filter((part) => part !== "").join(" and ");
}

interface Obstacle {
  readonly reason: ChangeReason;
  readonly other?: Task;
  readonly because: string;
}

/** The first thing that makes the old place illegal beside the rest of the new schedule. */
function whyNot(plan: Plan, task: Task, old: Assignment, placed: ReadonlyMap<string, Placement>): Obstacle {
  const occupied = { start: old.start, end: old.start + task.durationMinutes };
  const usedBy = (user: Task, bundleId: string): readonly string[] =>
    user.bundles.find((bundle) => bundle.id === bundleId)?.resourceIds ?? [];
  const resourceIds = usedBy(task, old.bundleId);

  if (occupied.start < plan.now) return { reason: "start_has_passed", because: "its old start has passed" };
  if (occupied.end > plan.deadline) {
    return { reason: "ends_after_deadline", because: "it would end after the deadline" };
  }
  const closed = plan.resources.find(
    ({ id, blocked }) => resourceIds.includes(id) && blocked.some((time) => overlaps(time, occupied)),
  );
  if (closed !== undefined)
    return { reason: "resource_blocked", because: `"${closed.name}" is blocked at its old time` };

  const others = plan.tasks.flatMap((other) => {
    const place = placed.get(other.id);
    if (place === undefined || other.id === task.id) return [];
    return [{ other, place, time: { start: place.start, end: place.start + other.durationMinutes } }];
  });
  const waitsFor = others.find(
    ({ other, time }) => bindingPredecessorIds(task).includes(other.id) && occupied.start < time.end,
  );
  if (waitsFor !== undefined) {
    const { other } = waitsFor;
    return { reason: "waits_for_predecessor", other, because: `it waits for "${other.title}"` };
  }
  const neededBy = others.find(
    ({ other, time }) => bindingPredecessorIds(other).includes(task.id) && time.start < occupied.end,
  );
  if (neededBy !== undefined) {
    const { other } = neededBy;
    return { reason: "successor_needs_it", other, because: `"${other.title}" needs it to end sooner` };
  }
  const takenBy = others.find(
    ({ other, place, time }) =>
      overlaps(time, occupied) && usedBy(other, place.bundleId).some((id) => resourceIds.includes(id)),
  );
  if (takenBy !== undefined) {
    const { other } = takenBy;
    return { reason: "resource_taken", other, because: `"${other.title}" now needs the same resource at that time` };
  }
  // Moving it back would be legal and better, so only an unfinished search can end here.
  return { reason: "no_reason_found", because: "the search has not found a plan that keeps it in place" };
}

function describeOmissions(plan: Plan, omittedIds: readonly string[], isProven: boolean): readonly TaskOmission[] {
  const impossible = new Map(impossibleTasks(plan).map((entry) => [entry.taskId, entry]));
  return plan.tasks
    .filter((task) => omittedIds.includes(task.id))
    .map((task): TaskOmission => {
      const taskId = task.id;
      const cause = impossible.get(taskId);
      if (cause !== undefined) {
        return { taskId, reason: "impossible", otherTaskId: cause.otherTaskId, message: cause.message };
      }
      const before = plan.tasks.find(({ id }) => omittedIds.includes(id) && bindingPredecessorIds(task).includes(id));
      if (before !== undefined) {
        const message = `"${task.title}" waits for "${before.title}", which is left out.`;
        return { taskId, reason: "predecessor_omitted", otherTaskId: before.id, message };
      }
      return isProven
        ? {
            taskId,
            reason: "no_room",
            otherTaskId: null,
            message: `"${task.title}" does not fit beside the work that is kept.`,
          }
        : {
            taskId,
            reason: "no_room_found_yet",
            otherTaskId: null,
            message: `No room was found for "${task.title}" so far.`,
          };
    });
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

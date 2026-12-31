import type { TaskChange, TaskOmission } from "./explain.ts";
import type { Objective } from "./objective.ts";
import type { Assignment, Plan, Task } from "./plan.ts";
import { compareText, hasStarted, type Schedule } from "./schedule.ts";

export interface PlaceChange {
  readonly taskId: string;
  readonly title: string;
  /** `placed` gives a place to a task that had none. */
  readonly kind: "moved" | "placed" | "left_out";
  readonly from: Assignment | null;
  readonly to: Assignment | null;
  /** True when a pinned task is left out, because without a place there is nothing to pin. */
  readonly losesPin: boolean;
  /** Why it could not stay, in words; null for a task that had no place to leave. */
  readonly reason: string | null;
}

/** The plan's own places, read as a schedule. */
export function scheduleOf({ tasks }: Plan): Schedule {
  return tasks.map(({ id, assignment }) => ({ taskId: id, assignment }));
}

/**
 * The plan once a legal schedule is accepted: its places become the new
 * baseline. A task that is left out loses its place, and with it its pin.
 */
export function withSchedule(plan: Plan, schedule: Schedule): Plan {
  const places = new Map(schedule.map(({ taskId, assignment }) => [taskId, assignment]));
  return {
    ...plan,
    tasks: plan.tasks.map((task): Task => {
      const assignment = places.get(task.id) ?? null;
      return { ...task, assignment, status: assignment === null ? "planned" : task.status };
    }),
  };
}

/** Everything that accepting the schedule would change, in the plan's order. */
export function describeChanges(
  plan: Plan,
  schedule: Schedule,
  why: { readonly changed: readonly TaskChange[]; readonly omitted: readonly TaskOmission[] },
): readonly PlaceChange[] {
  const accepted = withSchedule(plan, schedule);
  const reasons = new Map([...why.changed, ...why.omitted].map(({ taskId, message }) => [taskId, message]));
  return plan.tasks.flatMap((task, index): readonly PlaceChange[] => {
    const from = task.assignment;
    const to = accepted.tasks[index]?.assignment ?? null;
    if (from?.start === to?.start && from?.bundleId === to?.bundleId) return [];
    return [
      {
        taskId: task.id,
        title: task.title,
        kind: to === null ? "left_out" : from === null ? "placed" : "moved",
        from,
        to,
        losesPin: to === null && task.status === "pinned",
        reason: from === null ? null : (reasons.get(task.id) ?? null),
      },
    ];
  });
}

/** What a second repair has to do differently from the first one. */
export interface RepairCondition {
  /** `keeps` a task that the first leaves out, or `holds` one in place that the first moves. */
  readonly kind: "keeps" | "holds";
  readonly taskId: string;
}

/**
 * The differences a person would ask for next, most important first: every task
 * that was left out, by falling value, and then every task that was moved, by
 * falling shift. Ties go to the lower id.
 */
export function conditionsAgainst(plan: Plan, { omittedTaskIds, placements }: Objective): readonly RepairCondition[] {
  const byWeight = (weighed: readonly { readonly taskId: string; readonly weight: number }[]): readonly string[] =>
    [...weighed].sort((a, b) => b.weight - a.weight || compareText(a.taskId, b.taskId)).map(({ taskId }) => taskId);
  const omitted = plan.tasks
    .filter(({ id }) => omittedTaskIds.includes(id))
    .map(({ id, value }) => ({ taskId: id, weight: value ?? 0 }));
  const moved = plan.tasks.flatMap(({ id, assignment }) => {
    const place = placements.find(({ taskId }) => taskId === id);
    if (assignment === null || place === undefined) return [];
    if (assignment.start === place.start && assignment.bundleId === place.bundleId) return [];
    return [{ taskId: id, weight: Math.abs(place.start - assignment.start) }];
  });
  return [
    ...byWeight(omitted).map((taskId): RepairCondition => ({ kind: "keeps", taskId })),
    ...byWeight(moved).map((taskId): RepairCondition => ({ kind: "holds", taskId })),
  ];
}

/**
 * A plan whose legal schedules are exactly the plan's own that meet the
 * condition: the task becomes mandatory, and is pinned if it has to stay. The
 * result may be invalid, when the pin meets another fixed place.
 */
export function underCondition(plan: Plan, { kind, taskId }: RepairCondition): Plan {
  return {
    ...plan,
    tasks: plan.tasks.map((task): Task => {
      if (task.id !== taskId) return task;
      return { ...task, mandatory: true, value: null, status: kind === "holds" ? "pinned" : task.status };
    }),
  };
}

/**
 * Takes the organizer's choices from `before` and the facts from `current`.
 * Places, pins, omissions and the deadline go back. The current time, started
 * work and every other edit stay, and so do tasks that are new since.
 */
export function restoreChoices(current: Plan, before: Plan): Plan {
  const earlier = new Map(before.tasks.map((task) => [task.id, task]));
  return {
    ...current,
    deadline: before.deadline,
    tasks: current.tasks.map((task): Task => {
      const old = earlier.get(task.id);
      if (old === undefined || hasStarted(task) || hasStarted(old)) return task;
      return { ...task, assignment: old.assignment, status: old.status };
    }),
  };
}

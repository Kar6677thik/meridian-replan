import type { Minute, Plan } from "./plan.ts";
import { compareText, type Schedule } from "./schedule.ts";

/** Where one kept task ended up. */
export interface Placement {
  readonly taskId: string;
  readonly start: Minute;
  readonly bundleId: string;
}

/** The tiers that rank two schedules of one plan, most important first. */
export interface Ranking {
  /** Total value of the optional tasks that are kept. More is better; less is better below. */
  readonly keptValue: number;
  /** Kept tasks whose start or bundle differs from the baseline, each counted once. */
  readonly changedCount: number;
  readonly totalShiftMinutes: number;
  /** When the last kept task ends, and never before `now`. */
  readonly finish: Minute;
  /** Kept tasks in code-unit order of their ids. This settles every remaining tie. */
  readonly placements: readonly Placement[];
}

export interface Objective extends Ranking {
  /** Tasks left out, in code-unit order. */
  readonly omittedTaskIds: readonly string[];
}

/**
 * Measures a schedule against the plan's own assignments, the last accepted
 * baseline. Tasks without a baseline place cannot have moved, so they count in
 * neither the changes nor the shifts.
 */
export function measureSchedule(plan: Plan, schedule: Schedule): Objective {
  const assignments = new Map(schedule.map(({ taskId, assignment }) => [taskId, assignment]));
  const placements: Placement[] = [];
  const omittedTaskIds: string[] = [];
  let keptValue = 0;
  let changedCount = 0;
  let totalShiftMinutes = 0;
  let finish = plan.now;
  for (const task of [...plan.tasks].sort((a, b) => compareText(a.id, b.id))) {
    const place = assignments.get(task.id) ?? null;
    if (place === null) {
      omittedTaskIds.push(task.id);
      continue;
    }
    placements.push({ taskId: task.id, start: place.start, bundleId: place.bundleId });
    keptValue += task.value ?? 0;
    finish = Math.max(finish, place.start + task.durationMinutes);
    if (task.assignment === null) continue;
    if (task.assignment.start !== place.start || task.assignment.bundleId !== place.bundleId) changedCount += 1;
    totalShiftMinutes += Math.abs(place.start - task.assignment.start);
  }
  return { keptValue, changedCount, totalShiftMinutes, finish, placements, omittedTaskIds };
}

/** Negative when `a` is better, positive when `b` is, and 0 only for the same schedule. */
export function compareRankings(a: Ranking, b: Ranking): number {
  return (
    b.keptValue - a.keptValue ||
    a.changedCount - b.changedCount ||
    a.totalShiftMinutes - b.totalShiftMinutes ||
    a.finish - b.finish ||
    comparePlacements(a.placements, b.placements, (x, y) => compareText(x.taskId, y.taskId)) ||
    comparePlacements(a.placements, b.placements, (x, y) => x.start - y.start) ||
    comparePlacements(a.placements, b.placements, (x, y) => compareText(x.bundleId, y.bundleId))
  );
}

/** Compares the first difference; if one list is the beginning of the other, the shorter comes first. */
function comparePlacements(
  a: readonly Placement[],
  b: readonly Placement[],
  compare: (x: Placement, y: Placement) => number,
): number {
  for (const [index, x] of a.entries()) {
    const y = b[index];
    if (y === undefined) return 1;
    const order = compare(x, y);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

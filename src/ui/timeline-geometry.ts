import {
  type Interval,
  MAX_HORIZON_MINUTES,
  MINUTES_PER_DAY,
  type Minute,
  overlaps,
  type Plan,
  type Resource,
  type Task,
} from "../domain/plan.ts";
import type { PlaceChange } from "../domain/proposal.ts";

const FULL_WIDTH_PERCENT = 100;
/** Keeps a session that is almost over from being stretched into a few huge minutes. */
const MIN_RANGE_MINUTES = 15;
const TICK_MINUTES = 15;

/** Where to draw something, in percent of the time axis. */
export interface Span {
  readonly left: number;
  readonly width: number;
}

export interface TimelineBlock {
  readonly task: Task;
  readonly occupied: Interval;
  /** Work that overlaps on one resource is drawn in separate lanes, so nothing hides behind it. */
  readonly lane: number;
  /** False for the copies of a task on its second and further resources. */
  readonly primary: boolean;
}

export interface TimelineRow {
  readonly resource: Resource;
  readonly blocks: readonly TimelineBlock[];
  readonly laneCount: number;
}

export interface TimelineLayout {
  readonly rows: readonly TimelineRow[];
  /** Tasks without a place, in the plan's order. */
  readonly unplaced: readonly Task[];
}

/**
 * The stretch of time to draw: from now to the deadline, and as much more as
 * recorded, overdue or overrunning work needs. That extra is limited, because
 * an imported plan may hold a start that is a day away.
 */
export function timelineRange(plan: Plan): Interval {
  const placed = plan.tasks.flatMap((task) => occupiedBy(task) ?? []);
  const start = Math.min(plan.now, ...placed.map((occupied) => occupied.start));
  const end = Math.max(plan.now, plan.deadline, ...placed.map((occupied) => occupied.end));
  const from = Math.max(start, plan.now - MAX_HORIZON_MINUTES);
  const to = Math.min(end, Math.max(plan.now, plan.deadline) + MAX_HORIZON_MINUTES);
  return { start: from, end: Math.max(to, from + MIN_RANGE_MINUTES) };
}

/** The position of a minute. What lies outside the range sticks to its edge. */
export function percentAt({ start, end }: Interval, minute: Minute): number {
  const within = Math.max(start, Math.min(end, minute));
  return ((within - start) / (end - start)) * FULL_WIDTH_PERCENT;
}

export function spanOf(range: Interval, { start, end }: Interval): Span {
  const left = percentAt(range, start);
  return { left, width: percentAt(range, end) - left };
}

/** Quarter hours of the clock inside the range. */
export function tickMinutes({ start, end }: Interval): readonly Minute[] {
  const ticks: Minute[] = [];
  for (let tick = Math.ceil(start / TICK_MINUTES) * TICK_MINUTES; tick < end; tick += TICK_MINUTES) ticks.push(tick);
  return ticks;
}

export interface DayBoundary {
  readonly minute: Minute;
  readonly label: string;
}

/** Every midnight strictly inside the range, because clock times start again there. */
export function dayBoundaries({ start, end }: Interval): readonly DayBoundary[] {
  const boundaries: DayBoundary[] = [];
  for (let day = Math.floor(start / MINUTES_PER_DAY) + 1; day * MINUTES_PER_DAY < end; day += 1) {
    boundaries.push({ minute: day * MINUTES_PER_DAY, label: `Midnight, day ${day + 1} begins` });
  }
  return boundaries;
}

/** Sorts tasks into one row per resource. A task that needs several resources appears in each of their rows. */
export function layOutTimeline(plan: Plan): TimelineLayout {
  const shown = new Set<string>();
  const rows = plan.resources.map((resource): TimelineRow => {
    const here = plan.tasks
      .flatMap((task) => {
        const occupied = occupiedBy(task);
        return occupied !== null && usesResource(task, resource.id) ? [{ task, occupied }] : [];
      })
      .toSorted((a, b) => a.occupied.start - b.occupied.start);
    const blocks: TimelineBlock[] = [];
    for (const { task, occupied } of here) {
      const taken = new Set(blocks.filter((other) => overlaps(other.occupied, occupied)).map(({ lane }) => lane));
      let lane = 0;
      while (taken.has(lane)) lane += 1;
      blocks.push({ task, occupied, lane, primary: !shown.has(task.id) });
      shown.add(task.id);
    }
    return { resource, blocks, laneCount: Math.max(1, ...blocks.map(({ lane }) => lane + 1)) };
  });
  return { rows, unplaced: plan.tasks.filter(({ id }) => !shown.has(id)) };
}

/** Copies of the tasks that a suggestion would place elsewhere, at the place it suggests. */
export function suggestedTasks(plan: Plan, changes: readonly PlaceChange[]): readonly Task[] {
  return changes.flatMap(({ taskId, to }) => {
    const task = plan.tasks.find(({ id }) => id === taskId);
    return task === undefined || to === null ? [] : [{ ...task, assignment: to }];
  });
}

/** The order in which arrow keys visit the tasks: as drawn, row by row, and each task once. */
export function focusOrder({ rows, unplaced }: TimelineLayout): readonly string[] {
  const placed = rows.flatMap(({ blocks }) => blocks.filter(({ primary }) => primary).map(({ task }) => task.id));
  return [...placed, ...unplaced.map(({ id }) => id)];
}

function occupiedBy({ assignment, durationMinutes }: Task): Interval | null {
  return assignment === null ? null : { start: assignment.start, end: assignment.start + durationMinutes };
}

function usesResource({ assignment, bundles }: Task, resourceId: string): boolean {
  return bundles.some(({ id, resourceIds }) => id === assignment?.bundleId && resourceIds.includes(resourceId));
}

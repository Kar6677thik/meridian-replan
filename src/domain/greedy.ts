import { type Assignment, overlaps, type Plan, type Task } from "./plan.ts";
import {
  bindingPredecessorIds,
  compareText,
  hasStarted,
  inDependencyOrder,
  requiredTaskIds,
  type Schedule,
} from "./schedule.ts";

type Places = ReadonlyMap<string, Assignment>;

/**
 * A first legal schedule for the search to improve on. Required work goes first,
 * then optional tasks by falling value, each on the free place nearest to its
 * baseline. Null means that this one pass got stuck, never that nothing exists.
 */
export function seedSchedule(plan: Plan): Schedule | null {
  const order = inDependencyOrder(plan);
  const required = requiredTaskIds(plan);
  const isFixed = (task: Task): boolean => task.status !== "planned";
  const needed = order.filter((task) => required.has(task.id));
  let places = placeAll(plan, new Map(), [...needed.filter(isFixed), ...needed.filter((task) => !isFixed(task))]);
  if (places === null) return null;
  const optional = order
    .filter((task) => !required.has(task.id))
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || compareText(a.id, b.id));
  for (const task of optional) {
    if (places.has(task.id)) continue;
    const chain = withAncestors(plan, task);
    const missing: readonly Task[] = order.filter((candidate) => chain.has(candidate.id) && !places?.has(candidate.id));
    places = placeAll(plan, places, missing) ?? places;
  }
  return toSchedule(plan, places);
}

/**
 * The simple repair a person would do by hand, kept as the baseline for the
 * experiment: nothing changes its resource, and each task slides later until it
 * fits, in baseline order. Null means that it could not save the required work.
 */
export function rightShift(plan: Plan): Schedule | null {
  const required = requiredTaskIds(plan);
  const places = new Map<string, Assignment>();
  for (const task of plan.tasks) {
    if (task.status !== "planned" && task.assignment !== null && fits(plan, places, task, task.assignment)) {
      places.set(task.id, task.assignment);
    }
  }
  const waiting = [...inDependencyOrder(plan)];
  const handled = new Set<string>();
  while (waiting.length > 0) {
    const ready = waiting.filter((task) => bindingPredecessorIds(task).every((before) => handled.has(before)));
    const [next] = ready.sort(
      (a, b) =>
        (a.assignment?.start ?? plan.deadline) - (b.assignment?.start ?? plan.deadline) || compareText(a.id, b.id),
    );
    if (next === undefined) break;
    waiting.splice(waiting.indexOf(next), 1);
    handled.add(next.id);
    if (next.status === "planned") {
      const bundleId = next.assignment?.bundleId ?? next.bundles[0]?.id ?? "";
      const from = Math.max(plan.now, next.assignment?.start ?? plan.now);
      for (let start = from; start + next.durationMinutes <= plan.deadline; start += 1) {
        if (!fits(plan, places, next, { start, bundleId })) continue;
        places.set(next.id, { start, bundleId });
        break;
      }
    }
    // A pin placed at the beginning still falls if something it waits for did not fit.
    if (bindingPredecessorIds(next).some((before) => !places.has(before))) places.delete(next.id);
    if (!places.has(next.id) && required.has(next.id)) return null;
  }
  return toSchedule(plan, places);
}

export function toSchedule(plan: Plan, places: Places): Schedule {
  return plan.tasks.map((task) => ({ taskId: task.id, assignment: places.get(task.id) ?? null }));
}

/** Adds the tasks one by one, or returns null if any of them has no place left. */
function placeAll(plan: Plan, places: Places, tasks: readonly Task[]): Places | null {
  const added = new Map(places);
  for (const task of tasks) {
    const place = nearestPlace(plan, added, task);
    if (place === null) return null;
    added.set(task.id, place);
  }
  return added;
}

function nearestPlace(plan: Plan, places: Places, task: Task): Assignment | null {
  const { assignment, status } = task;
  if (status !== "planned") {
    return assignment !== null && fits(plan, places, task, assignment) ? assignment : null;
  }
  const lastStart = plan.deadline - task.durationMinutes;
  const starts = Array.from({ length: Math.max(0, lastStart - plan.now + 1) }, (_, minute) => plan.now + minute);
  const shift = ({ start }: Assignment): number => (assignment === null ? 0 : Math.abs(start - assignment.start));
  const otherBundle = ({ bundleId }: Assignment): number => (bundleId === assignment?.bundleId ? 0 : 1);
  const nearestFirst = task.bundles
    .flatMap(({ id }) => starts.map((start): Assignment => ({ start, bundleId: id })))
    .sort(
      (a, b) =>
        shift(a) - shift(b) ||
        otherBundle(a) - otherBundle(b) ||
        a.start - b.start ||
        compareText(a.bundleId, b.bundleId),
    );
  return nearestFirst.find((place) => fits(plan, places, task, place)) ?? null;
}

/** Whether a place is legal beside the places already given, in both directions of a dependency. */
function fits(plan: Plan, places: Places, task: Task, place: Assignment): boolean {
  const occupied = { start: place.start, end: place.start + task.durationMinutes };
  if (occupied.end > plan.deadline || (!hasStarted(task) && occupied.start < plan.now)) return false;
  const resourceIds = resourcesOf(task, place);
  if (
    !hasStarted(task) &&
    plan.resources.some(
      ({ id, blocked }) => resourceIds.includes(id) && blocked.some((time) => overlaps(time, occupied)),
    )
  ) {
    return false;
  }
  return plan.tasks.every((other) => {
    const taken = places.get(other.id);
    if (taken === undefined || other.id === task.id) return true;
    const end = taken.start + other.durationMinutes;
    if (bindingPredecessorIds(task).includes(other.id) && occupied.start < end) return false;
    if (bindingPredecessorIds(other).includes(task.id) && taken.start < occupied.end) return false;
    const shares = resourcesOf(other, taken).some((id) => resourceIds.includes(id));
    return !shares || !overlaps(occupied, { start: taken.start, end });
  });
}

function resourcesOf(task: Task, { bundleId }: Assignment): readonly string[] {
  return task.bundles.find((bundle) => bundle.id === bundleId)?.resourceIds ?? [];
}

function withAncestors(plan: Plan, task: Task): ReadonlySet<string> {
  const chain = new Set([task.id]);
  for (const id of chain) {
    const member = plan.tasks.find((candidate) => candidate.id === id);
    if (member !== undefined) for (const before of bindingPredecessorIds(member)) chain.add(before);
  }
  return chain;
}

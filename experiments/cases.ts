import { type LateTask, reportDelay } from "../src/domain/delay.ts";
import { type Assignment, type Interval, overlaps, type Plan, type Task, type TaskStatus } from "../src/domain/plan.ts";
import { hasStarted } from "../src/domain/schedule.ts";
import { validatePlan } from "../src/domain/validate.ts";
import { randomPlan, strataOf } from "../tests/random-plans.ts";
import { plan, resource, seededRandom, task } from "../tests/support.ts";

type Random = ReturnType<typeof seededRandom>;
type Range = readonly [min: number, max: number];

/** The four difficulties that the brief names. Every one gets the same number of cases. */
export const CASE_STRATA = ["contention", "tight deadline", "pins", "optional work"] as const;
export type CaseStratum = (typeof CASE_STRATA)[number];

export type SizeClass = "tiny" | "medium" | "full";
/**
 * `drawn`: tasks and old places are independent draws, so the old places collide at random.
 * `delayed`: a plan that fitted, some of it already done, after `reportDelay` recorded late work.
 */
export type Kind = "drawn" | "delayed";

export interface CaseSpec {
  readonly id: string;
  readonly seed: number;
  readonly stratum: CaseStratum;
  readonly size: SizeClass;
  readonly kind: Kind;
}

export interface Case extends CaseSpec {
  readonly plan: Plan;
  /** Draws thrown away before this one because they were not a valid case of the stratum. No solver saw them. */
  readonly redraws: number;
}

interface Shape {
  readonly tasks: Range;
  readonly resources: Range;
  readonly duration: Range;
  readonly horizon: Range;
  readonly maxLate: number;
}

const SHAPES: Readonly<Record<SizeClass, Shape>> = {
  tiny: { tasks: [2, 4], resources: [1, 3], duration: [1, 6], horizon: [5, 12], maxLate: 3 },
  medium: { tasks: [5, 8], resources: [2, 4], duration: [5, 20], horizon: [75, 120], maxLate: 15 },
  full: { tasks: [9, 12], resources: [3, 8], duration: [5, 30], horizon: [120, 240], maxLate: 20 },
};

/** Of every ten cases of a stratum, two can be enumerated and five have nine tasks or more. */
const SIZE_PATTERN: readonly SizeClass[] = [
  "tiny",
  "tiny",
  "medium",
  "medium",
  "medium",
  "full",
  "full",
  "full",
  "full",
  "full",
];

const MAX_REDRAWS = 100_000;
/** The session of a delayed plan opens between 10:00 and 23:59, so some of them cross midnight. */
const OPENING: Range = [600, 1439];

/** The first `count` cases of a master seed. Case `i` depends on `masterSeed + i` alone. */
export function caseSpecs(masterSeed: number, count: number): readonly CaseSpec[] {
  return Array.from({ length: count }, (_, index) => {
    const round = Math.floor(index / CASE_STRATA.length);
    return {
      id: `c${String(index + 1).padStart(4, "0")}`,
      seed: masterSeed + index,
      stratum: at(CASE_STRATA, index),
      size: at(SIZE_PATTERN, round),
      // Alternates, and starts the other way round in every repeat of the pattern, so that each size gets both.
      kind: (round + Math.floor(round / SIZE_PATTERN.length)) % 2 === 0 ? "drawn" : "delayed",
    };
  });
}

/** Draws until the plan is valid, has the size of its class and really shows the difficulty it stands for. */
export function drawCase(spec: CaseSpec): Case {
  const random = seededRandom(spec.seed);
  const shape = SHAPES[spec.size];
  for (let redraws = 0; redraws < MAX_REDRAWS; redraws += 1) {
    const candidate = spec.kind === "drawn" ? drawPlan(random, shape, spec) : drawDelayedPlan(random, shape, spec);
    if (candidate !== null && fitsSpec(candidate, shape, spec)) {
      return { ...spec, plan: { ...candidate, id: spec.id, revision: 0 }, redraws };
    }
  }
  throw new Error(`No plan for ${JSON.stringify(spec)} in ${MAX_REDRAWS} draws.`);
}

function fitsSpec(candidate: Plan, shape: Shape, { stratum }: CaseSpec): boolean {
  const open = candidate.tasks.filter((entry) => !hasStarted(entry));
  return candidate.tasks.length >= shape.tasks[0] && open.length >= 2 && caseStrataOf(candidate).includes(stratum);
}

const CONTENDED_SHARE = 0.8;
const TIGHT_SHARE = 0.05;
const OPTIONAL_SHARE = 1 / 3;

/** Which of the four difficulties a plan shows, measured from the plan alone. */
export function caseStrataOf(candidate: Plan): readonly CaseStratum[] {
  const { now, deadline, tasks } = candidate;
  const open = tasks.filter((entry) => !hasStarted(entry));
  const lastEnd = Math.max(
    ...tasks.map(({ assignment, durationMinutes }) => (assignment === null ? now : assignment.start + durationMinutes)),
  );
  const shows: Readonly<Record<CaseStratum, boolean>> = {
    contention: candidate.resources.some(({ id, blocked }) => {
      const minutes = Array.from({ length: deadline - now }, (_, minute) => now + minute);
      const free = minutes.filter((minute) => !blocked.some(({ start, end }) => start <= minute && minute < end));
      return openDemand(candidate, id) >= CONTENDED_SHARE * free.length;
    }),
    "tight deadline": lastEnd >= deadline - TIGHT_SHARE * (deadline - now),
    pins: tasks.some(({ status }) => status === "pinned"),
    "optional work": open.filter(({ mandatory }) => !mandatory).length >= OPTIONAL_SHARE * open.length,
  };
  return CASE_STRATA.filter((stratum) => shows[stratum]);
}

/** The four above and what else `strataOf` sees, for the table of what the cases contain. */
export function featuresOf(candidate: Plan): readonly string[] {
  const others = strataOf(candidate).filter((stratum) => !CASE_STRATA.some((name) => name === stratum));
  return [...caseStrataOf(candidate), ...others];
}

/** Minutes of unfinished work that can go nowhere but on this resource. */
function openDemand({ now, tasks }: Plan, resourceId: string): number {
  return tasks
    .filter(({ status, bundles }) => status !== "finished" && bundles.every((b) => b.resourceIds.includes(resourceId)))
    .reduce((sum, { status, assignment, durationMinutes }) => {
      const worked = status === "running" && assignment !== null ? now - assignment.start : 0;
      return sum + durationMinutes - worked;
    }, 0);
}

function drawPlan(random: Random, { tasks, resources, duration, horizon }: Shape, { stratum }: CaseSpec): Plan {
  const size = {
    maxTasks: tasks[1],
    maxResources: resources[1],
    minHorizon: horizon[0],
    maxHorizon: horizon[1],
    maxDuration: duration[1],
  };
  return randomPlan(random, size, stratum);
}

/** Null when the draw did not lead to a valid plan or to a delay that can be reported. */
function drawDelayedPlan(random: Random, shape: Shape, { stratum }: CaseSpec): Plan | null {
  const before = drawPlanUnderWay(random, shape, stratum);
  if (validatePlan(before).length > 0) return null;
  const running = before.tasks.filter(({ status }) => status === "running");
  const lateTask = running[random(Math.max(1, running.length))];
  const late: readonly LateTask[] =
    lateTask === undefined ? [] : [{ taskId: lateTask.id, minutes: 1 + random(shape.maxLate) }];
  // Time may pass before the delay is noticed, but not beyond the end of work that still runs.
  const overAt = running.map(({ id, assignment, durationMinutes }) => {
    const extra = id === lateTask?.id ? (late[0]?.minutes ?? 0) : 0;
    return (assignment?.start ?? 0) + durationMinutes + extra;
  });
  const lastNow = Math.min(before.deadline, before.now + shape.maxLate, ...overAt.map((end) => end - 1));
  const now = before.now + random(lastNow - before.now + 1);
  const outcome = reportDelay(before, { now, late, releasedPinIds: [] });
  if (outcome.ok) return outcome.plan;
  if (outcome.code !== "pins_in_the_way") return null;
  const releasedPinIds = [...new Set(outcome.pins.map(({ pinnedTaskId }) => pinnedTaskId))];
  const again = reportDelay(before, { now, late, releasedPinIds });
  return again.ok ? again.plan : null;
}

/** A plan whose places fit when the session opened, seen at some minute of its first third. */
function drawPlanUnderWay(random: Random, shape: Shape, lean: CaseStratum): Plan {
  const between = ([min, max]: Range): number => min + random(max - min + 1);
  const percent = (share: number): boolean => random(100) < share;
  const opening = between(OPENING);
  const resourceCount = lean === "contention" ? 1 + random(2) : between(shape.resources);
  const resources = Array.from({ length: resourceCount }, (_, index) => {
    const start = opening + random(shape.horizon[1]);
    return resource(`r${index}`, { blocked: percent(20) ? [{ start, end: start + between(shape.duration) }] : [] });
  });
  const ids = shuffledIds(random, between(shape.tasks));
  const busy: Occupied[] = resources.flatMap(({ id, blocked }) => blocked.map((time) => ({ ...time, id })));
  const tasks: Task[] = [];
  for (const [index, id] of ids.entries()) {
    const durationMinutes = between(shape.duration);
    const mandatory = !percent(lean === "optional work" ? 75 : 50);
    const predecessors = tasks.slice(0, index).filter(() => percent(15));
    const bundles = Array.from({ length: percent(30) ? 2 : 1 }, (_, bundle) => {
      const used = resources.filter(() => percent(25)).map((entry) => entry.id);
      return { id: `b${bundle}`, resourceIds: used.length > 0 ? used : [`r${random(resourceCount)}`] };
    });
    // A tenth of the tasks are new and have no place yet. What waits for them has none either.
    const isNew = percent(10) || predecessors.some(({ assignment }) => assignment === null);
    const ready = Math.max(
      opening,
      ...predecessors.map((entry) => (entry.assignment?.start ?? 0) + entry.durationMinutes),
    );
    const gap = lean !== "contention" && percent(25) ? random(shape.duration[1]) : 0;
    const bundle = at(bundles, 0);
    const start = firstFree(busy, bundle.resourceIds, ready + gap, durationMinutes);
    const assignment: Assignment | null = isNew ? null : { start, bundleId: bundle.id };
    if (!isNew) for (const used of bundle.resourceIds) busy.push({ id: used, start, end: start + durationMinutes });
    tasks.push(
      task(id, {
        durationMinutes,
        mandatory,
        value: mandatory ? null : 1 + random(20),
        predecessorIds: predecessors.map((entry) => entry.id),
        bundles,
        assignment,
      }),
    );
  }
  const closing = Math.max(
    opening + 1,
    ...tasks.map(({ assignment, durationMinutes }) => (assignment?.start ?? opening) + durationMinutes),
  );
  const slack = lean === "tight deadline" ? random(3) : random(shape.duration[1] + 1);
  const now = opening + random(Math.floor((closing - opening) / 3) + 1);
  const statusAt = ({ assignment, durationMinutes }: Task): TaskStatus => {
    if (assignment === null) return "planned";
    if (assignment.start + durationMinutes <= now) return "finished";
    if (assignment.start <= now) return "running";
    return percent(lean === "pins" ? 50 : 10) ? "pinned" : "planned";
  };
  return plan({
    now,
    deadline: closing + slack,
    resources,
    tasks: tasks.map((entry) => ({ ...entry, status: statusAt(entry) })),
  });
}

interface Occupied extends Interval {
  readonly id: string;
}

function firstFree(busy: readonly Occupied[], resourceIds: readonly string[], from: number, duration: number): number {
  const inTheWay = (start: number): Occupied | undefined =>
    busy.find((time) => resourceIds.includes(time.id) && overlaps(time, { start, end: start + duration }));
  let start = from;
  for (let other = inTheWay(start); other !== undefined; other = inTheWay(start)) start = other.end;
  return start;
}

/** Shuffled against the drawing order, which is also a dependency order, so that no rule can lean on it. */
function shuffledIds(random: Random, count: number): readonly string[] {
  const left = Array.from({ length: count }, (_, index) => String.fromCharCode(97 + index));
  return Array.from({ length: count }, () => left.splice(random(left.length), 1)[0] ?? "");
}

function at<T>(list: readonly T[], index: number): T {
  const found = list[index % list.length];
  if (found === undefined) throw new Error("The list is empty.");
  return found;
}

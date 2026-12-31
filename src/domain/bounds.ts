import type { Placement, Ranking } from "./objective.ts";
import type { Interval, Minute, Plan, Task } from "./plan.ts";
import { bindingPredecessorIds, compareText, hasStarted, inDependencyOrder, requiredTaskIds } from "./schedule.ts";

// The argument for each rule in this file is in docs/design.md, "Search".

/**
 * One kind of place for a task: a bundle, a window of starts, and the side of the
 * baseline it lies on. Within an option a task's shift only grows or only falls
 * with its start, so its best start is always one end of the window.
 */
export interface Option {
  readonly bundleId: string;
  /** Bit r is set when the option occupies resource r. */
  readonly uses: number;
  /** `held` is the baseline itself, `free` belongs to a task that has none. */
  readonly side: "held" | "earlier" | "later" | "free";
  readonly earliest: Minute;
  readonly latest: Minute;
}

/** What is still open for one task. No options means that it is left out. */
export interface Domain {
  readonly options: readonly Option[];
  readonly required: boolean;
}

/** `first` must end before `second` starts. Numbers are positions in `Problem.jobs`. */
export interface Order {
  readonly first: number;
  readonly second: number;
}

export interface Job {
  readonly taskId: string;
  readonly duration: number;
  readonly value: number;
  readonly baselineStart: Minute | null;
  readonly started: boolean;
}

interface ClosedTime extends Interval {
  readonly uses: number;
}

/** The plan in the form the search needs. Jobs are in code-unit order of their task ids. */
export interface Problem {
  readonly now: Minute;
  readonly deadline: Minute;
  readonly jobs: readonly Job[];
  /** Positions in `jobs`, each after everything it waits for. */
  readonly sequence: readonly number[];
  readonly dependencies: readonly Order[];
  /** Per resource: blocked times and started work, merged so that they are disjoint and in order. */
  readonly closed: readonly (readonly ClosedTime[])[];
}

export function toProblem(plan: Plan): { readonly problem: Problem; readonly domains: readonly Domain[] } {
  const tasks = [...plan.tasks].sort((a, b) => compareText(a.id, b.id));
  const position = new Map(tasks.map((task, index) => [task.id, index]));
  const positionOf = (id: string): number => known(position.get(id));
  const required = requiredTaskIds(plan);
  return {
    problem: {
      now: plan.now,
      deadline: plan.deadline,
      jobs: tasks.map((task) => ({
        taskId: task.id,
        duration: task.durationMinutes,
        value: task.value ?? 0,
        baselineStart: task.assignment?.start ?? null,
        started: hasStarted(task),
      })),
      sequence: inDependencyOrder(plan).map((task) => positionOf(task.id)),
      dependencies: tasks.flatMap((task, second) =>
        bindingPredecessorIds(task).map((id) => ({ first: positionOf(id), second })),
      ),
      closed: plan.resources.map((resource, index) => {
        const history = tasks.filter(hasStarted).flatMap((task): readonly Interval[] => {
          const { assignment, bundles, durationMinutes } = task;
          const bundle = bundles.find((candidate) => candidate.id === assignment?.bundleId);
          if (assignment === null || !bundle?.resourceIds.includes(resource.id)) return [];
          return [{ start: assignment.start, end: assignment.start + durationMinutes }];
        });
        return merge([...resource.blocked, ...history]).map((time) => ({ ...time, uses: 1 << index }));
      }),
    },
    domains: tasks.map((task) => ({ options: optionsOf(plan, task), required: required.has(task.id) })),
  };
}

/** Splits every start from `now` to the deadline into options that do not overlap. */
function optionsOf(plan: Plan, task: Task): readonly Option[] {
  const { assignment, durationMinutes, status } = task;
  const lastStart = plan.deadline - durationMinutes;
  const firstStart = hasStarted(task) ? 0 : plan.now;
  const options = [...task.bundles]
    .sort((a, b) => compareText(a.id, b.id))
    .flatMap(({ id: bundleId, resourceIds }): readonly Option[] => {
      const uses = plan.resources.reduce(
        (mask, { id }, index) => (resourceIds.includes(id) ? mask | (1 << index) : mask),
        0,
      );
      const option = (side: Option["side"], earliest: Minute, latest: Minute): Option => ({
        bundleId,
        uses,
        side,
        earliest: Math.max(earliest, firstStart),
        latest: Math.min(latest, lastStart),
      });
      if (assignment === null) return [option("free", firstStart, lastStart)];
      const { start } = assignment;
      const isBaseline = bundleId === assignment.bundleId;
      if (status !== "planned") return isBaseline ? [option("held", start, start)] : [];
      return isBaseline
        ? [
            option("held", start, start),
            option("later", start + 1, lastStart),
            option("earlier", firstStart, start - 1),
          ]
        : [option("later", start, lastStart), option("earlier", firstStart, start - 1)];
    });
  return options.filter(({ earliest, latest }) => earliest <= latest);
}

/** Joins times that touch or overlap, so that a sum of their lengths counts no minute twice. */
function merge(times: readonly Interval[]): readonly Interval[] {
  const merged: Interval[] = [];
  for (const time of [...times].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last !== undefined && time.start <= last.end) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, time.end) };
    } else {
      merged.push(time);
    }
  }
  return merged;
}

/**
 * Removes starts that no legal schedule can use, and leaves out optional tasks
 * that have none left, until nothing changes. Null proves that these domains
 * hold no legal schedule.
 */
export function narrow(
  problem: Problem,
  domains: readonly Domain[],
  orders: readonly Order[],
): readonly Domain[] | null {
  const narrowed = [...domains];
  const links = [...problem.dependencies, ...orders];
  let settled = false;
  while (!settled) {
    settled = true;
    for (const index of problem.sequence) {
      const before = known(narrowed[index]);
      const after = narrowOne(problem, narrowed, links, index, before);
      if (after === null) return null;
      if (after === before) continue;
      narrowed[index] = after;
      settled = false;
    }
  }
  return narrowed;
}

function narrowOne(
  problem: Problem,
  domains: readonly Domain[],
  links: readonly Order[],
  index: number,
  domain: Domain,
): Domain | null {
  if (domain.options.length === 0) return domain.required ? null : domain;
  const job = known(problem.jobs[index]);
  let { required } = domain;
  let floor = Number.NEGATIVE_INFINITY;
  let ceiling = Number.POSITIVE_INFINITY;
  let predecessorIsOut = false;
  for (const { first, second } of links) {
    if (second === index) {
      const before = known(domains[first]);
      if (before.options.length === 0) predecessorIsOut = true;
      else floor = Math.max(floor, earliestOf(before) + known(problem.jobs[first]).duration);
    }
    // A successor that may still be left out does not limit anything yet.
    if (first === index && known(domains[second]).required) {
      required = true;
      ceiling = Math.min(ceiling, latestOf(known(domains[second])) - job.duration);
    }
  }
  const obstacles = job.started ? [] : [...problem.closed.flat(), ...certainWork(problem, domains, index)];
  const options = predecessorIsOut
    ? []
    : domain.options.flatMap((option) => {
        const inWay = obstacles.filter(({ uses }) => (uses & option.uses) !== 0);
        const earliest = firstOpening(Math.max(option.earliest, floor), job.duration, inWay);
        const latest = lastOpening(Math.min(option.latest, ceiling), job.duration, inWay);
        if (earliest > latest) return [];
        return [earliest === option.earliest && latest === option.latest ? option : { ...option, earliest, latest }];
      });
  if (options.length === 0) return required ? null : { options, required };
  const isUnchanged =
    required === domain.required &&
    options.length === domain.options.length &&
    options.every((option, at) => option === domain.options[at]);
  return isUnchanged ? domain : { options, required };
}

/** The minutes that other required, unstarted tasks occupy wherever in their window they start. */
function certainWork(problem: Problem, domains: readonly Domain[], except: number): readonly ClosedTime[] {
  return domains.flatMap((domain, index) => {
    const { duration, started } = known(problem.jobs[index]);
    if (index === except || started || !domain.required || domain.options.length === 0) return [];
    const start = latestOf(domain);
    const end = earliestOf(domain) + duration;
    return start < end ? [{ start, end, uses: commonUses(domain) }] : [];
  });
}

function firstOpening(from: Minute, duration: number, closed: readonly Interval[]): Minute {
  let start = from;
  for (let next = blocker(start, duration, closed); next !== undefined; next = blocker(start, duration, closed)) {
    start = next.end;
  }
  return start;
}

function lastOpening(from: Minute, duration: number, closed: readonly Interval[]): Minute {
  let start = from;
  for (let next = blocker(start, duration, closed); next !== undefined; next = blocker(start, duration, closed)) {
    start = next.start - duration;
  }
  return start;
}

function blocker(start: Minute, duration: number, closed: readonly Interval[]): Interval | undefined {
  return closed.find((time) => time.start < start + duration && start < time.end);
}

/** What the best start of one task would cost if nothing else were in its way. */
export interface Estimate {
  readonly start: Minute;
  /** Empty while the bundle is open, which sorts before every real id. */
  readonly bundleId: string;
  readonly uses: number;
  readonly changed: number;
  readonly shift: number;
  /** False when the start is only a lower bound, because several options remain and none is `held`. */
  readonly settled: boolean;
}

export function estimate(job: Job, domain: Domain): Estimate {
  const [only, ...others] = domain.options;
  const single = domain.options.find(({ side }) => side === "held") ?? (others.length === 0 ? only : undefined);
  if (single !== undefined) {
    const start = bestStart(single);
    const { bundleId, uses } = single;
    return { start, bundleId, uses, changed: changeOf(single), shift: shiftOf(job, single), settled: true };
  }
  return {
    start: earliestOf(domain),
    bundleId: "",
    uses: commonUses(domain),
    changed: Math.min(...domain.options.map(changeOf)),
    shift: Math.min(...domain.options.map((option) => shiftOf(job, option))),
    settled: false,
  };
}

function bestStart({ side, earliest, latest }: Option): Minute {
  return side === "earlier" ? latest : earliest;
}

function changeOf({ side }: Option): number {
  return side === "earlier" || side === "later" ? 1 : 0;
}

function shiftOf({ baselineStart }: Job, option: Option): number {
  return baselineStart === null ? 0 : Math.abs(bestStart(option) - baselineStart);
}

/** Ranks at least as well as every legal schedule in these domains. Null proves that there is none. */
export function optimisticRanking(problem: Problem, domains: readonly Domain[]): Ranking | null {
  const lost = valueLostToOverload(problem, domains);
  if (lost === null) return null;
  const placements: Placement[] = [];
  const counted: number[] = [];
  let keptValue = -lost;
  let changedCount = 0;
  let totalShiftMinutes = 0;
  let finish = problem.now;
  for (const [index, domain] of domains.entries()) {
    if (domain.options.length === 0) continue;
    const job = known(problem.jobs[index]);
    keptValue += job.value;
    // Once something has to go, an optional task may be it, and then it costs nothing below.
    if (lost > 0 && !domain.required) continue;
    const best = estimate(job, domain);
    counted.push(index);
    changedCount += best.changed;
    totalShiftMinutes += best.shift;
    finish = Math.max(finish, best.start + job.duration);
    placements.push({ taskId: job.taskId, start: best.start, bundleId: best.bundleId });
  }
  finish = Math.max(finish, earliestFinish(problem, domains, counted));
  // With tasks still to drop, which ids remain is unknown, so the bound claims nothing about ties.
  return { keptValue, changedCount, totalShiftMinutes, finish, placements: lost > 0 ? [] : placements };
}

interface Demand {
  readonly start: Minute;
  readonly end: Minute;
  readonly duration: number;
  readonly value: number;
  readonly required: boolean;
}

/** The unstarted tasks that need this resource whichever option they take. */
function demandOn(resource: number, problem: Problem, domains: readonly Domain[], among: readonly number[]): Demand[] {
  return among.flatMap((index) => {
    const domain = known(domains[index]);
    const { duration, started, value } = known(problem.jobs[index]);
    if (started || (commonUses(domain) & (1 << resource)) === 0) return [];
    return [
      { start: earliestOf(domain), end: latestOf(domain) + duration, duration, value, required: domain.required },
    ];
  });
}

/**
 * Looks for a stretch of time in which the tasks that must fit inside it need
 * more minutes than the resource has open. Returns the least value that has to be
 * given up in the worst such stretch, or null if required work alone overfills one.
 */
function valueLostToOverload(problem: Problem, domains: readonly Domain[]): number | null {
  const kept = [...domains.keys()].filter((index) => known(domains[index]).options.length > 0);
  let worst = 0;
  for (const [resource, closed] of problem.closed.entries()) {
    const demands = demandOn(resource, problem, domains, kept);
    for (const from of new Set(demands.map(({ start }) => start))) {
      for (const until of new Set(demands.map(({ end }) => end))) {
        const inside = demands.filter(({ start, end }) => start >= from && end <= until);
        if (inside.length === 0) continue;
        const excess = minutesOf(inside) - openMinutes(from, until, closed);
        if (excess <= 0) continue;
        const lost = cheapestRemoval(
          inside.filter(({ required }) => !required),
          excess,
        );
        if (lost === null) return null;
        worst = Math.max(worst, lost);
      }
    }
  }
  return worst;
}

/** The least value that frees this many minutes if tasks could be cut in parts, rounded up. */
function cheapestRemoval(optional: readonly Demand[], minutes: number): number | null {
  let missing = minutes;
  let lost = 0;
  for (const { duration, value } of [...optional].sort((a, b) => a.value * b.duration - b.value * a.duration)) {
    if (duration >= missing) return lost + Math.ceil((value * missing) / duration);
    missing -= duration;
    lost += value;
  }
  return null;
}

/** The earliest minute by which some resource could have done all the work it certainly gets. */
function earliestFinish(problem: Problem, domains: readonly Domain[], counted: readonly number[]): Minute {
  let finish = problem.now;
  for (const [resource, closed] of problem.closed.entries()) {
    const demands = demandOn(resource, problem, domains, counted);
    for (const from of new Set(demands.map(({ start }) => start))) {
      let end = from + minutesOf(demands.filter(({ start }) => start >= from));
      for (const time of closed) {
        if (time.end > from && time.start < end) end += time.end - Math.max(time.start, from);
      }
      finish = Math.max(finish, end);
    }
  }
  return finish;
}

function minutesOf(demands: readonly Demand[]): number {
  return demands.reduce((sum, { duration }) => sum + duration, 0);
}

function openMinutes(from: Minute, until: Minute, closed: readonly Interval[]): number {
  return closed.reduce(
    (open, { start, end }) => open - Math.max(0, Math.min(end, until) - Math.max(start, from)),
    until - from,
  );
}

function earliestOf({ options }: Domain): Minute {
  return options.reduce((least, { earliest }) => Math.min(least, earliest), Number.POSITIVE_INFINITY);
}

function latestOf({ options }: Domain): Minute {
  return options.reduce((most, { latest }) => Math.max(most, latest), Number.NEGATIVE_INFINITY);
}

function commonUses({ options }: Domain): number {
  return options.reduce((common, { uses }) => common & uses, -1);
}

/** For positions that exist by construction; anything else is a defect, not an input error. */
export function known<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("A position in the search points at nothing.");
  return value;
}

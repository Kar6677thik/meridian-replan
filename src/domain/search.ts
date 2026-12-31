import {
  type Domain,
  type Estimate,
  estimate,
  known,
  narrow,
  type Option,
  type Order,
  optimisticRanking,
  type Problem,
  toProblem,
} from "./bounds.ts";
import { type Explanation, explain } from "./explain.ts";
import { seedSchedule, toSchedule } from "./greedy.ts";
import { compareRankings, measureSchedule, type Objective, type Ranking } from "./objective.ts";
import { isWholeNumberIn, type Plan } from "./plan.ts";
import type { Schedule } from "./schedule.ts";
import { validatePlan } from "./validate.ts";

export const DEFAULT_MAX_EXPANSIONS = 50_000;

/** ADR 0001 defines what each status claims. */
export type RepairStatus = "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "UNKNOWN";

interface Outcome {
  /** Every expansion spent on this plan so far, continuations included. */
  readonly nodesVisited: number;
  readonly explanation: Explanation;
  /** Where to continue from; null exactly when the answer is proven. */
  readonly paused: PausedSearch | null;
}

export type Repair = Outcome &
  (
    | { readonly status: "OPTIMAL" | "FEASIBLE"; readonly schedule: Schedule; readonly objective: Objective }
    | { readonly status: "INFEASIBLE" | "UNKNOWN"; readonly schedule: null; readonly objective: null }
  );

/** A set of schedules still to look at: every one that fits the domains and the orders. */
interface Branch {
  readonly domains: readonly Domain[];
  readonly orders: readonly Order[];
  readonly bound: Ranking;
}

/** Plain data, so a worker can keep it or send it. Treat the contents as private. */
export interface PausedSearch {
  readonly plan: Plan;
  readonly problem: Problem;
  /** The last one is looked at next. */
  readonly open: readonly Branch[];
  readonly best: Objective | null;
  readonly nodesVisited: number;
}

/**
 * Finds the best legal schedule for a plan that `validatePlan` accepts, within a
 * budget of expanded branches. The same plan and budget always give the same
 * answer, and only a finished search claims `OPTIMAL` or `INFEASIBLE`.
 */
export function repairPlan(plan: Plan, maxExpansions: number = DEFAULT_MAX_EXPANSIONS): Repair {
  if (validatePlan(plan).length > 0) throw new Error("Only a valid plan can be repaired.");
  const { problem, domains } = toProblem(plan);
  const root = toBranch(problem, domains, []);
  const seed = root === null ? null : seedSchedule(plan);
  return continueRepair(
    {
      plan,
      problem,
      open: root === null ? [] : [root],
      best: seed === null ? null : measureSchedule(plan, seed),
      nodesVisited: 0,
    },
    maxExpansions,
  );
}

/** Spends more budget on a paused search. Two budgets in a row do exactly what their sum would have done. */
export function continueRepair(paused: PausedSearch, maxExpansions: number = DEFAULT_MAX_EXPANSIONS): Repair {
  if (!isWholeNumberIn(maxExpansions, 0, Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("The search budget must be a whole number from 0.");
  }
  const { plan, problem } = paused;
  const open = [...paused.open];
  let { best } = paused;
  let spent = 0;
  const canImprove = ({ bound }: Branch): boolean => best === null || compareRankings(bound, best) < 0;

  while (spent < maxExpansions) {
    const branch = open.pop();
    if (branch === undefined) break;
    if (!canImprove(branch)) continue;
    spent += 1;
    const parts = split(problem, branch);
    if (parts === null) {
      const places = new Map(
        branch.bound.placements.map(({ taskId, start, bundleId }) => [taskId, { start, bundleId }]),
      );
      best = measureSchedule(plan, toSchedule(plan, places));
      continue;
    }
    // The most promising part goes last, because the last one is taken first.
    open.push(...parts.filter(canImprove).sort((a, b) => compareRankings(b.bound, a.bound)));
  }

  const left = open.filter(canImprove);
  const nodesVisited = paused.nodesVisited + spent;
  const isProven = left.length === 0;
  const next = isProven ? null : { plan, problem, open: left, best, nodesVisited };
  if (best === null) {
    const status = isProven ? "INFEASIBLE" : "UNKNOWN";
    const explanation = explain(plan, status, null, nodesVisited);
    return { status, schedule: null, objective: null, nodesVisited, explanation, paused: next };
  }
  const status = isProven ? "OPTIMAL" : "FEASIBLE";
  const schedule = toSchedule(
    plan,
    new Map(best.placements.map(({ taskId, start, bundleId }) => [taskId, { start, bundleId }])),
  );
  const explanation = explain(plan, status, best, nodesVisited);
  return { status, schedule, objective: best, nodesVisited, explanation, paused: next };
}

/** Null when no legal schedule fits. */
function toBranch(problem: Problem, domains: readonly Domain[], orders: readonly Order[]): Branch | null {
  const narrowed = narrow(problem, domains, orders);
  if (narrowed === null) return null;
  const bound = optimisticRanking(problem, narrowed);
  return bound === null ? null : { domains: narrowed, orders, bound };
}

/**
 * Puts every task at its own best place and looks for a reason why that is not a
 * schedule. If there is none, that placement is the best of the branch, and null
 * is returned. Otherwise the branch is divided so that no part allows the same
 * conflict and every schedule stays in exactly one part.
 */
function split(problem: Problem, { domains, orders }: Branch): readonly Branch[] | null {
  const estimates = domains.map((domain, index) =>
    domain.options.length === 0 ? null : estimate(known(problem.jobs[index]), domain),
  );
  const toParts = (parts: readonly Part[]): readonly Branch[] =>
    parts.flatMap(({ index, domain, order }) => {
      const changed = domain === undefined ? domains : domains.with(index, domain);
      return toBranch(problem, changed, order === undefined ? orders : [...orders, order]) ?? [];
    });

  let openest: number | null = null;
  for (const [index, best] of estimates.entries()) {
    if (best === null || best.settled) continue;
    if (openest === null || optionCount(domains, index) < optionCount(domains, openest)) openest = index;
  }
  if (openest !== null) return toParts(choices(openest, known(domains[openest])));

  const conflict = firstConflict(problem, estimates, [...problem.dependencies, ...orders]);
  if (conflict === null) return null;
  const { first, second } = conflict;
  for (const index of [second, first]) {
    const domain = known(domains[index]);
    if (!domain.required || domain.options.length > 1) return toParts(choices(index, domain));
  }
  if (!conflict.isOrdered) {
    return toParts([
      { index: first, order: { first, second } },
      { index: first, order: { first: second, second: first } },
    ]);
  }
  // Only a task that wants to start late can still be in the way of its successor.
  const [option] = known(domains[first]).options;
  const lastThatFits = known(estimates[second])?.start ?? 0;
  return toParts(cut(first, known(option), lastThatFits - known(problem.jobs[first]).duration));
}

/** One change to a branch: a new domain for the task, or one more order. */
interface Part {
  readonly index: number;
  readonly domain?: Domain;
  readonly order?: Order;
}

function optionCount(domains: readonly Domain[], index: number): number {
  return known(domains[index]).options.length;
}

function choices(index: number, { options, required }: Domain): readonly Part[] {
  const kept = options.map((option): Part => ({ index, domain: { options: [option], required: true } }));
  return required ? kept : [...kept, { index, domain: { options: [], required: false } }];
}

/** Starts up to `at` in one part, later ones in the other. */
function cut(index: number, option: Option, at: number): readonly Part[] {
  return [
    { index, domain: { options: [{ ...option, latest: at }], required: true } },
    { index, domain: { options: [{ ...option, earliest: at + 1 }], required: true } },
  ];
}

interface Conflict {
  readonly first: number;
  readonly second: number;
  /** Whether `first` already has to end before `second` starts. */
  readonly isOrdered: boolean;
}

/** The conflict that comes first in time, so that repairs grow outwards from the delay. */
function firstConflict(
  problem: Problem,
  estimates: readonly (Estimate | null)[],
  links: readonly Order[],
): Conflict | null {
  let found: Conflict | null = null;
  let foundAt = Number.POSITIVE_INFINITY;
  const consider = (conflict: Conflict, at: number): void => {
    if (at >= foundAt) return;
    found = conflict;
    foundAt = at;
  };
  for (const [second, b] of estimates.entries()) {
    for (const [first, a] of estimates.entries()) {
      if (a === null || b === null || first === second) continue;
      const endOfA = a.start + known(problem.jobs[first]).duration;
      const endOfB = b.start + known(problem.jobs[second]).duration;
      if (links.some((link) => link.first === first && link.second === second)) {
        if (b.start < endOfA) consider({ first, second, isOrdered: true }, b.start);
      } else if (first < second && (a.uses & b.uses) !== 0 && a.start < endOfB && b.start < endOfA) {
        const isReversed = links.some((link) => link.first === second && link.second === first);
        if (!isReversed) consider({ first, second, isOrdered: false }, Math.max(a.start, b.start));
      }
    }
  }
  return found;
}

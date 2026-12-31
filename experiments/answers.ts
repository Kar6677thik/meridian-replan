import { checkSchedule } from "../src/domain/check-schedule.ts";
import { rightShift } from "../src/domain/greedy.ts";
import { measureSchedule } from "../src/domain/objective.ts";
import type { Plan } from "../src/domain/plan.ts";
import type { Schedule } from "../src/domain/schedule.ts";
import { type RepairStatus, repairPlan } from "../src/domain/search.ts";
import { enumerateBest, placesOf } from "../tests/oracle.ts";

export const SOLVERS = ["right_shift", "enumeration", "search", "cp_sat"] as const;
export type Solver = (typeof SOLVERS)[number];

/** The first four tiers of the objective. The fifth only breaks ties, and CP-SAT does not model it. */
export const TIER_NAMES = ["kept value", "changed tasks", "shift in minutes", "finish"] as const;
export type Tiers = readonly [keptValue: number, changedCount: number, shiftMinutes: number, finish: number];
export const TIER_COUNT = TIER_NAMES.length;

/** Kept tasks only; a task that is not listed is left out. */
export type Places = Readonly<Record<string, readonly [start: number, bundleId: string]>>;

/** What a solver says about one case. */
export interface Claimed {
  readonly claim: RepairStatus;
  /** How many tiers, counted from the first, the solver says it has proven. A proof of infeasibility covers all. */
  readonly provenTiers: number;
  readonly tiers: Tiers | null;
  readonly places: Places | null;
  /** Search expansions, or CP-SAT's own time. Context only. */
  readonly effort: Readonly<Record<string, number>>;
}

/** The same, with what the independent checker and the objective's own measure make of the schedule. */
export interface Answer extends Claimed {
  readonly case: string;
  readonly solver: Solver;
  readonly violations: readonly string[];
  readonly measured: Tiers | null;
}

/** Adds the independent check. Nothing a solver suggests is recorded without it. */
export function inspect(caseId: string, plan: Plan, solver: Solver, claimed: Claimed): Answer {
  const { places } = claimed;
  if (places === null) return { case: caseId, solver, ...claimed, violations: [], measured: null };
  // Listed first in the solver's own terms, so that a task the plan does not have is reported and not dropped.
  const unknown = Object.keys(places).filter((id) => !plan.tasks.some((task) => task.id === id));
  const schedule: Schedule = [...plan.tasks.map(({ id }) => id), ...unknown].map((taskId) => {
    const place = places[taskId];
    return { taskId, assignment: place === undefined ? null : { start: place[0], bundleId: place[1] } };
  });
  const violations = checkSchedule(plan, schedule).violations.map(({ code, taskId }) => `${code}:${taskId}`);
  return { case: caseId, solver, ...claimed, violations, measured: tiersOf(measureSchedule(plan, schedule)) };
}

/** The right-shift baseline. It proves nothing, so it says FEASIBLE or UNKNOWN. */
export function askRightShift(plan: Plan): Claimed {
  const schedule = rightShift(plan);
  if (schedule === null) return { claim: "UNKNOWN", provenTiers: 0, tiers: null, places: null, effort: {} };
  const tiers = tiersOf(measureSchedule(plan, schedule));
  return { claim: "FEASIBLE", provenTiers: 0, tiers, places: toPlaces(schedule), effort: {} };
}

export function askSearch(plan: Plan, maxExpansions: number): Claimed {
  const { status, objective, schedule, nodesVisited } = repairPlan(plan, maxExpansions);
  return {
    claim: status,
    provenTiers: status === "OPTIMAL" || status === "INFEASIBLE" ? TIER_COUNT : 0,
    tiers: objective === null ? null : tiersOf(objective),
    places: schedule === null ? null : toPlaces(schedule),
    effort: { nodes: nodesVisited },
  };
}

export function askEnumeration(plan: Plan): Claimed {
  const best = enumerateBest(plan);
  if (best === null) return { claim: "INFEASIBLE", provenTiers: TIER_COUNT, tiers: null, places: null, effort: {} };
  const allValue = plan.tasks.reduce((sum, { value }) => sum + (value ?? 0), 0);
  const [lostValue, changed, shift, finish] = best.tiers;
  const tiers: Tiers = [allValue - lostValue, changed, shift, finish];
  return { claim: "OPTIMAL", provenTiers: TIER_COUNT, tiers, places: toPlaces(best.schedule), effort: {} };
}

/** How many combinations the enumerator would have to consider at most. It decides which cases it gets. */
export function candidateCount(plan: Plan): number {
  return plan.tasks.reduce((product, task) => product * placesOf(plan, task).length, 1);
}

function tiersOf(objective: ReturnType<typeof measureSchedule>): Tiers {
  return [objective.keptValue, objective.changedCount, objective.totalShiftMinutes, objective.finish];
}

function toPlaces(schedule: Schedule): Places {
  return Object.fromEntries(
    schedule.flatMap(({ taskId, assignment }) =>
      assignment === null ? [] : [[taskId, [assignment.start, assignment.bundleId] as const]],
    ),
  );
}

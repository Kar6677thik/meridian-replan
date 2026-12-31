import type { TaskOmission } from "../domain/explain.ts";
import { compareRankings, measureSchedule, type Objective } from "../domain/objective.ts";
import type { Minute, Plan, Task } from "../domain/plan.ts";
import {
  conditionsAgainst,
  describeChanges,
  type PlaceChange,
  type RepairCondition,
  underCondition,
} from "../domain/proposal.ts";
import type { Schedule } from "../domain/schedule.ts";
import { DEFAULT_MAX_EXPANSIONS } from "../domain/search.ts";
import { type PlanDiagnostic, validatePlan } from "../domain/validate.ts";
import {
  type DefectiveSuggestion,
  type FoundRepair,
  findRepair,
  isProven,
  type RepairOutcome,
  type RepairSearch,
  resumeRepair,
  type SearchFailure,
} from "./repair-search.ts";

/** The "five minutes" that the organizer can ask for. */
export const EXTRA_MINUTES = 5;

/** One checked repair that the organizer can look at and accept. Showing it changes nothing. */
export interface RepairProposal {
  /** The facts it was computed from. Accepting it is refused unless this version is still stored. */
  readonly plan: Plan;
  readonly schedule: Schedule;
  /**
   * `OPTIMAL` means that no legal repair which meets `condition` is better, and
   * without a condition that none is better at all. `FEASIBLE` is never a proof.
   */
  readonly status: "OPTIMAL" | "FEASIBLE";
  /** What this repair was asked to do differently from the other one. */
  readonly condition: RepairCondition | null;
  /** Measured against `plan`, with the value kept and every omitted task. */
  readonly objective: Objective;
  readonly changes: readonly PlaceChange[];
  readonly omitted: readonly TaskOmission[];
  /** What the status claims, in plain words. */
  readonly summary: string;
  /** Set when accepting this repair also moves the plan's deadline to this minute. */
  readonly newDeadline: Minute | null;
}

/**
 * Whether there is a second repair, and if not, why. `none_exists` is a proof,
 * `none_found` is not, and `nothing_to_trade` means that the best repair changes
 * nothing, so no other could be preferred to it.
 */
export type SecondRepair = "found" | "none_exists" | "none_found" | "nothing_to_trade";

export interface RepairPreviews {
  readonly ok: true;
  readonly plan: Plan;
  /** The search without conditions. Its explanation says why there may be no proposal at all. */
  readonly repair: FoundRepair;
  /** At most two, the better one first. */
  readonly proposals: readonly RepairProposal[];
  readonly second: SecondRepair;
  /** Expansions allowed so far: once for the best repair, and once for all attempts at a second. */
  readonly budget: number;
  readonly elapsedMs: number;
}

export type PreviewOutcome = RepairPreviews | SearchFailure | DefectiveSuggestion;

export interface DeadlineSide {
  readonly plan: Plan;
  readonly repair: FoundRepair;
  readonly proposal: RepairProposal | null;
}

export interface DeadlineComparison {
  readonly ok: true;
  readonly current: DeadlineSide;
  readonly extended: DeadlineSide;
  /** True unless both sides are proven. A difference between the two may then still disappear. */
  readonly isProvisional: boolean;
  /** Expansions allowed so far, for each side. */
  readonly budget: number;
  readonly elapsedMs: number;
}

export type ComparisonOutcome =
  | DeadlineComparison
  | SearchFailure
  | DefectiveSuggestion
  | { readonly ok: false; readonly code: "deadline_too_far"; readonly errors: readonly PlanDiagnostic[] };

/**
 * Finds the best repair and, if there is one, a second that differs in what a
 * person cares about: it keeps a task that the first leaves out, or else leaves
 * a task in place that the first moves. docs/design.md has the exact rule.
 */
export async function previewRepairs(
  search: RepairSearch,
  plan: Plan,
  maxExpansions: number = DEFAULT_MAX_EXPANSIONS,
): Promise<PreviewOutcome> {
  return withSecond(search, plan, await findRepair(search, plan, maxExpansions), maxExpansions);
}

/** Whether more steps could still change the preview: an answer without a proof, or no second repair yet. */
export function canSearchLonger({ repair, proposals, second }: RepairPreviews): boolean {
  return !isProven(repair) || second === "none_found" || proposals.some(({ status }) => status === "FEASIBLE");
}

/** Spends more on a preview that is not proven. The best repair goes on where it paused. */
export async function continuePreview(
  search: RepairSearch,
  { plan, repair, budget }: RepairPreviews,
  maxExpansions: number = DEFAULT_MAX_EXPANSIONS,
): Promise<PreviewOutcome> {
  return withSecond(search, plan, await goOn(search, repair, maxExpansions), budget + maxExpansions);
}

/**
 * Compares the plan's deadline with one that is five minutes later, on the same
 * facts and the same budget. The later one is a question, not a change: only
 * accepting its proposal, with consent to the new deadline, can move it.
 */
export async function compareDeadlines(
  search: RepairSearch,
  plan: Plan,
  maxExpansions: number = DEFAULT_MAX_EXPANSIONS,
): Promise<ComparisonOutcome> {
  const later: Plan = { ...plan, deadline: plan.deadline + EXTRA_MINUTES };
  const errors = validatePlan(later);
  if (errors.length > 0) return { ok: false, code: "deadline_too_far", errors };
  const current = await findRepair(search, plan, maxExpansions);
  if (!current.ok) return current;
  return compare(plan, current, later, await findRepair(search, later, maxExpansions), maxExpansions);
}

/** Gives every side that is not proven the same extra budget. */
export async function continueComparison(
  search: RepairSearch,
  { budget, current, extended }: DeadlineComparison,
  maxExpansions: number = DEFAULT_MAX_EXPANSIONS,
): Promise<ComparisonOutcome> {
  const first = await goOn(search, current.repair, maxExpansions);
  if (!first.ok) return first;
  const second = await goOn(search, extended.repair, maxExpansions);
  return compare(current.plan, first, extended.plan, second, budget + maxExpansions);
}

async function goOn(search: RepairSearch, repair: FoundRepair, maxExpansions: number): Promise<RepairOutcome> {
  if (repair.continuation === null) return { ok: true, repair, elapsedMs: 0 };
  return resumeRepair(search, repair.continuation, maxExpansions);
}

function compare(
  plan: Plan,
  current: RepairOutcome & { readonly ok: true },
  later: Plan,
  extended: RepairOutcome,
  budget: number,
): ComparisonOutcome {
  if (!extended.ok) return extended;
  return {
    ok: true,
    current: { plan, repair: current.repair, proposal: propose(plan, current.repair, null, null) },
    extended: {
      plan: later,
      repair: extended.repair,
      proposal: propose(later, extended.repair, null, later.deadline),
    },
    isProvisional: !(isProven(current.repair) && isProven(extended.repair)),
    budget,
    elapsedMs: current.elapsedMs + extended.elapsedMs,
  };
}

async function withSecond(
  search: RepairSearch,
  plan: Plan,
  best: RepairOutcome,
  budget: number,
): Promise<PreviewOutcome> {
  if (!best.ok) return best;
  const { repair } = best;
  let { elapsedMs } = best;
  const result = (proposals: readonly RepairProposal[], second: SecondRepair): RepairPreviews => ({
    ok: true,
    plan,
    repair,
    proposals,
    second,
    budget,
    elapsedMs,
  });
  const first = propose(plan, repair, null, null);
  if (first === null) return result([], repair.status === "INFEASIBLE" ? "none_exists" : "none_found");

  const conditions = conditionsAgainst(plan, first.objective);
  let left = budget;
  let isRuledOut = true;
  for (const condition of conditions) {
    const variant = underCondition(plan, condition);
    if (validatePlan(variant).length > 0) {
      // The old place meets another fixed one. That is final, unless the other one is a pin that could be left out.
      if (plan.tasks.some(isOptionalPin)) isRuledOut = false;
      continue;
    }
    const attempt = await findRepair(search, variant, left);
    if (!attempt.ok) return attempt;
    elapsedMs += attempt.elapsedMs;
    left -= attempt.repair.nodesVisited;
    const other = propose(plan, attempt.repair, condition, null);
    // While the first search is unfinished, a condition can lead to something better than what it has.
    if (other !== null) {
      return result(
        [first, other].sort((a, b) => compareRankings(a.objective, b.objective)),
        "found",
      );
    }
    if (!isProven(attempt.repair)) isRuledOut = false;
  }
  if (conditions.length === 0) return result([first], "nothing_to_trade");
  return result([first], isRuledOut ? "none_exists" : "none_found");
}

function isOptionalPin({ mandatory, status }: Task): boolean {
  return status === "pinned" && !mandatory;
}

function propose(
  plan: Plan,
  { explanation, schedule, status }: FoundRepair,
  condition: RepairCondition | null,
  newDeadline: Minute | null,
): RepairProposal | null {
  if (schedule === null) return null;
  return {
    plan,
    schedule,
    status,
    condition,
    objective: measureSchedule(plan, schedule),
    changes: describeChanges(plan, schedule, explanation),
    omitted: explanation.omitted,
    summary: condition === null ? explanation.summary : describeCondition(plan, condition, status),
    newDeadline,
  };
}

/** The search only saw the plan with the condition, so its own words would claim too much. */
function describeCondition(plan: Plan, { kind, taskId }: RepairCondition, status: "OPTIMAL" | "FEASIBLE"): string {
  const title = plan.tasks.find(({ id }) => id === taskId)?.title ?? taskId;
  const does = kind === "keeps" ? `keeps "${title}"` : `leaves "${title}" where it was`;
  return status === "OPTIMAL"
    ? `This is the best legal plan that ${does}.`
    : `This plan is legal and ${does}, but the search stopped early and a better one may exist.`;
}

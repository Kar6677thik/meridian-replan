import { checkSchedule, type ScheduleViolation } from "../domain/check-schedule.ts";
import type { Explanation } from "../domain/explain.ts";
import { compareRankings, measureSchedule, type Objective } from "../domain/objective.ts";
import type { Plan } from "../domain/plan.ts";
import type { Schedule } from "../domain/schedule.ts";

/** Names a paused search. Only the search that returned it knows what to do with it. */
export interface Continuation {
  readonly requestId: string;
  readonly plan: Plan;
  /** Expansions already spent, so that a lost search can be repeated up to the same point. */
  readonly nodesVisited: number;
}

interface Findings {
  /** Every expansion spent on this plan so far, continuations included. */
  readonly nodesVisited: number;
  readonly explanation: Explanation;
  /** Null exactly when the answer is proven. */
  readonly continuation: Continuation | null;
}

/** ADR 0001 defines what each status claims. */
export type FoundRepair = Findings &
  (
    | { readonly status: "OPTIMAL" | "FEASIBLE"; readonly schedule: Schedule; readonly objective: Objective }
    | { readonly status: "INFEASIBLE" | "UNKNOWN"; readonly schedule: null; readonly objective: null }
  );

/** The organizer stopped the search, or asked for another. There is no status and no suggestion. */
export interface Cancelled {
  readonly ok: false;
  readonly code: "cancelled";
}

export interface WorkerFailed {
  readonly ok: false;
  readonly code: "worker_failed";
  readonly message: string;
}

/** The search suggested something that the independent check refuses. This is a defect, so nothing is shown. */
export interface DefectiveSuggestion {
  readonly ok: false;
  readonly code: "defective_suggestion";
  /** Empty when the schedule is legal and only its reported objective is wrong. */
  readonly violations: readonly ScheduleViolation[];
}

export interface Searched {
  readonly ok: true;
  readonly repair: FoundRepair;
  /** Measured around the whole exchange. It is information only and decides nothing. */
  readonly elapsedMs: number;
}

export type SearchFailure = Cancelled | WorkerFailed;
export type SearchOutcome = Searched | SearchFailure;
export type RepairOutcome = Searched | SearchFailure | DefectiveSuggestion;

/**
 * Runs one search at a time, away from the caller's thread. Starting another
 * one cancels the one before. Every call settles once, and never with a result
 * after it was cancelled.
 */
export interface RepairSearch {
  /** Searches a valid plan, spending at most this many expansions. */
  search(plan: Plan, maxExpansions: number): Promise<SearchOutcome>;
  /** Goes on from where a search paused, with this many expansions more. */
  resume(continuation: Continuation, maxExpansions: number): Promise<SearchOutcome>;
  /** Stops the search that is running, if there is one. */
  cancel(): void;
}

/** Searches, and lets a suggestion through only after the independent check has accepted it. */
export async function findRepair(search: RepairSearch, plan: Plan, maxExpansions: number): Promise<RepairOutcome> {
  return withoutDefects(plan, await search.search(plan, maxExpansions));
}

export async function resumeRepair(
  search: RepairSearch,
  continuation: Continuation,
  maxExpansions: number,
): Promise<RepairOutcome> {
  return withoutDefects(continuation.plan, await search.resume(continuation, maxExpansions));
}

function withoutDefects(plan: Plan, outcome: SearchOutcome): RepairOutcome {
  if (!outcome.ok || outcome.repair.schedule === null) return outcome;
  const { objective, schedule } = outcome.repair;
  const { violations } = checkSchedule(plan, schedule);
  const isMeasuredRight = violations.length === 0 && compareRankings(measureSchedule(plan, schedule), objective) === 0;
  return isMeasuredRight ? outcome : { ok: false, code: "defective_suggestion", violations };
}

export function isProven({ status }: Pick<FoundRepair, "status">): boolean {
  return status === "OPTIMAL" || status === "INFEASIBLE";
}

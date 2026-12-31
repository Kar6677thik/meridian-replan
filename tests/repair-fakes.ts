import type { Continuation, FoundRepair, RepairSearch, SearchOutcome } from "../src/application/repair-search.ts";
import type { Plan } from "../src/domain/plan.ts";
import { continueRepair, type PausedSearch, type Repair, repairPlan } from "../src/domain/search.ts";

/** Each search takes this long, whatever it does, because the tests inject the time. */
export const FAKE_ELAPSED_MS = 7;

export interface DirectSearch extends RepairSearch {
  /** What was asked for, in order: `search 100` or `resume 100`. */
  readonly calls: readonly string[];
}

/** Runs the real search on the spot, without a worker. */
export function createDirectSearch(): DirectSearch {
  const pauses = new Map<string, PausedSearch>();
  const calls: string[] = [];
  const answer = (plan: Plan, { paused, ...found }: Repair): SearchOutcome => {
    const requestId = String(calls.length);
    if (paused !== null) pauses.set(requestId, paused);
    const continuation: Continuation | null =
      paused === null ? null : { requestId, plan, nodesVisited: found.nodesVisited };
    return { ok: true, repair: { ...found, continuation }, elapsedMs: FAKE_ELAPSED_MS };
  };
  return {
    calls,
    async search(plan, maxExpansions) {
      calls.push(`search ${maxExpansions}`);
      return answer(plan, repairPlan(plan, maxExpansions));
    },
    async resume({ requestId, plan }, maxExpansions) {
      calls.push(`resume ${maxExpansions}`);
      const paused = pauses.get(requestId);
      if (paused === undefined) throw new Error(`No search is paused under ${requestId}.`);
      return answer(plan, continueRepair(paused, maxExpansions));
    },
    cancel() {},
  };
}

/** Answers from a function, for outcomes that the real search would never give. */
export function createScriptedSearch(answer: (plan: Plan, call: number) => SearchOutcome): RepairSearch {
  let calls = 0;
  const next = async (plan: Plan): Promise<SearchOutcome> => {
    calls += 1;
    return answer(plan, calls);
  };
  return { search: next, resume: ({ plan }) => next(plan), cancel() {} };
}

/** Changes what the real search answers, as a defect would. */
export function sabotage(outcome: SearchOutcome, change: (repair: FoundRepair) => FoundRepair): SearchOutcome {
  return outcome.ok ? { ...outcome, repair: change(outcome.repair) } : outcome;
}

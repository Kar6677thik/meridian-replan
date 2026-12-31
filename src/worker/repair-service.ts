import { continueRepair, type PausedSearch, type Repair, repairPlan } from "../domain/search.ts";
import { type ReplyMessage, type ResumeMessage, readRequest, type SearchMessage } from "./messages.ts";

/**
 * Expansions between two looks at the inbox. It changes how soon a cancelled
 * search stops, never what a search answers.
 */
export const EXPANSIONS_PER_TURN = 250;
/** Two proposals and the two sides of a comparison. Older pauses are dropped and can be searched again. */
export const MAX_PAUSED_SEARCHES = 4;

export interface RepairService {
  /** Takes one message. Throws when it is not a request, because then there is nobody to answer. */
  receive(data: unknown): void;
}

/**
 * The worker's side of the protocol. It runs one search at a time, in short
 * turns, so that a cancel or a newer request is heard while it runs. `nextTurn`
 * must let waiting messages in before it settles.
 */
export function createRepairService(
  reply: (message: ReplyMessage) => void,
  nextTurn: () => Promise<void>,
): RepairService {
  const pausedSearches = new Map<string, PausedSearch>();
  let runningId: string | null = null;

  function keepPause(requestId: string, paused: PausedSearch): void {
    pausedSearches.set(requestId, paused);
    for (const [oldId, { plan }] of pausedSearches) {
      // A pause of another version could only lead to a repair that is refused as outdated.
      const isOutdated = plan.id !== paused.plan.id || plan.revision !== paused.plan.revision;
      if (isOutdated || pausedSearches.size > MAX_PAUSED_SEARCHES) pausedSearches.delete(oldId);
    }
  }

  /** Null when the search was cancelled or replaced on the way. */
  async function run(
    { requestId, maxExpansions }: SearchMessage | ResumeMessage,
    start: (budget: number) => Repair,
  ): Promise<Repair | null> {
    let left = maxExpansions;
    const spend = (step: (budget: number) => Repair): Repair => {
      const budget = Math.min(left, EXPANSIONS_PER_TURN);
      left -= budget;
      return step(budget);
    };
    let repair = spend(start);
    while (repair.paused !== null && left > 0) {
      await nextTurn();
      if (runningId !== requestId) return null;
      const { paused } = repair;
      repair = spend((budget) => continueRepair(paused, budget));
    }
    return repair;
  }

  async function answer(request: SearchMessage | ResumeMessage): Promise<void> {
    const { requestId, baseRevision } = request;
    const ids = { requestId, baseRevision };
    runningId = requestId;
    try {
      let start: (budget: number) => Repair;
      if (request.kind === "search") {
        const { plan } = request;
        start = (budget) => repairPlan(plan, budget);
      } else {
        const paused = pausedSearches.get(request.pausedRequestId);
        if (paused === undefined || paused.plan.revision !== baseRevision) {
          reply({ kind: "nothing_to_resume", ...ids });
          return;
        }
        start = (budget) => continueRepair(paused, budget);
      }
      const repair = await run(request, start);
      if (repair === null) return;
      const { paused, ...found } = repair;
      // The old pause goes only now, so that a cancelled continuation can be asked for again.
      if (request.kind === "resume") pausedSearches.delete(request.pausedRequestId);
      if (paused !== null) keepPause(requestId, paused);
      reply({ kind: "answer", ...ids, ...found, canResume: paused !== null });
    } catch (error) {
      reply({ kind: "failed", ...ids, message: String(error) });
    }
  }

  return {
    receive(data) {
      const request = readRequest(data);
      if (request === null) throw new Error("The worker received a message that is not a valid request.");
      if (request.kind !== "cancel") void answer(request);
      else if (runningId === request.requestId) runningId = null;
    },
  };
}

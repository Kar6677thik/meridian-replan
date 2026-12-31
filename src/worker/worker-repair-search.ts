import type { Continuation, RepairSearch, SearchOutcome } from "../application/repair-search.ts";
import type { Plan } from "../domain/plan.ts";
import { type AnswerMessage, type RequestMessage, readIds, readReply } from "./messages.ts";

/** A running worker, reduced to what the client needs. */
export interface WorkerLink {
  post(message: RequestMessage): void;
  /** Ends the worker at once. */
  end(): void;
}

export type StartWorker = (onMessage: (data: unknown) => void, onFailure: (message: string) => void) => WorkerLink;

interface Current {
  readonly requestId: string;
  readonly plan: Plan;
  readonly startedAt: number;
  /** What to ask for if the worker has lost the paused search: the same total from the beginning. */
  readonly totalExpansions: number;
  readonly settle: (outcome: SearchOutcome) => void;
}

/**
 * The page's side of the protocol. The worker is started by the first search and
 * kept. A request that is cancelled is forgotten here before the worker even
 * hears of it, so no reply can bring it back. `clock` gives milliseconds.
 */
export function createWorkerRepairSearch(start: StartWorker, clock: () => number): RepairSearch {
  let link: WorkerLink | null = null;
  let current: Current | null = null;
  let requests = 0;

  /** Settles the running request, after which every reply to it is outdated. */
  function finish(outcome: SearchOutcome): void {
    const finished = current;
    current = null;
    finished?.settle(outcome);
  }

  /** A worker that broke once is not trusted again: the next search starts a new one. */
  function fail(message: string): void {
    link?.end();
    link = null;
    finish({ ok: false, code: "worker_failed", message });
  }

  function connect(): WorkerLink {
    if (link !== null) return link;
    const started: WorkerLink = start(
      (data) => {
        if (link === started) receive(data);
      },
      (message) => {
        if (link === started) fail(message);
      },
    );
    link = started;
    return started;
  }

  function receive(data: unknown): void {
    const ids = readIds(data);
    if (ids !== null) {
      const isCurrent = ids.requestId === current?.requestId && ids.baseRevision === current.plan.revision;
      if (!isCurrent) return;
    }
    const reply = readReply(data);
    if (reply === null) {
      fail("The worker sent a reply that cannot be read.");
      return;
    }
    if (current === null) return;
    if (reply.kind === "failed") {
      fail(reply.message);
      return;
    }
    const { requestId, plan, startedAt, totalExpansions } = current;
    if (reply.kind === "nothing_to_resume") {
      // The same total from the beginning gives the same answer. It only repeats the work.
      connect().post({
        kind: "search",
        requestId,
        baseRevision: plan.revision,
        plan,
        maxExpansions: totalExpansions,
      });
      return;
    }
    finish({ ok: true, repair: toRepair(reply, plan), elapsedMs: clock() - startedAt });
  }

  function cancel(): void {
    if (current === null) return;
    const { requestId } = current;
    finish({ ok: false, code: "cancelled" });
    link?.post({ kind: "cancel", requestId });
  }

  function request(
    plan: Plan,
    totalExpansions: number,
    toMessage: (requestId: string) => RequestMessage,
  ): Promise<SearchOutcome> {
    cancel();
    return new Promise((resolve) => {
      requests += 1;
      const requestId = String(requests);
      current = { requestId, plan, startedAt: clock(), totalExpansions, settle: resolve };
      try {
        connect().post(toMessage(requestId));
      } catch (error) {
        // A browser can refuse to start a worker at all, for example because of a policy.
        fail(`The worker could not be reached. ${String(error)}`);
      }
    });
  }

  return {
    search: (plan, maxExpansions) =>
      request(plan, maxExpansions, (requestId) => ({
        kind: "search",
        requestId,
        baseRevision: plan.revision,
        plan,
        maxExpansions,
      })),
    resume: ({ requestId: pausedRequestId, plan, nodesVisited }: Continuation, maxExpansions) =>
      request(plan, nodesVisited + maxExpansions, (requestId) => ({
        kind: "resume",
        requestId,
        baseRevision: plan.revision,
        pausedRequestId,
        maxExpansions,
      })),
    cancel,
  };
}

function toRepair(answer: AnswerMessage, plan: Plan): (SearchOutcome & { readonly ok: true })["repair"] {
  const { requestId, nodesVisited, explanation, canResume } = answer;
  const continuation = canResume ? { requestId, plan, nodesVisited } : null;
  const shared = { nodesVisited, explanation, continuation };
  return answer.schedule === null
    ? { ...shared, status: answer.status, schedule: null, objective: null }
    : { ...shared, status: answer.status, schedule: answer.schedule, objective: answer.objective };
}

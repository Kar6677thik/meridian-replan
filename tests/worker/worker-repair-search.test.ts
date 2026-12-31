import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { previewRepairs } from "../../src/application/repair-preview.ts";
import type { SearchOutcome } from "../../src/application/repair-search.ts";
import type { Plan } from "../../src/domain/plan.ts";
import { repairPlan } from "../../src/domain/search.ts";
import type { ReplyMessage, RequestMessage } from "../../src/worker/messages.ts";
import { createRepairService } from "../../src/worker/repair-service.ts";
import { createWorkerRepairSearch, type StartWorker } from "../../src/worker/worker-repair-search.ts";
import { busyPlan, crowdedPlan } from "../crowded-plan.ts";
import { must } from "../oracle.ts";
import { plan } from "../support.ts";

interface FakeWorker {
  readonly sent: RequestMessage[];
  readonly say: (data: unknown) => void;
  readonly crash: (message: string) => void;
  ended: boolean;
}

/** A client whose workers do nothing until the test speaks for them, and whose clock the test moves. */
function open() {
  const workers: FakeWorker[] = [];
  const time = { ms: 100 };
  const start: StartWorker = (say, crash) => {
    const worker: FakeWorker = { sent: [], say, crash, ended: false };
    workers.push(worker);
    return {
      post: (message) => worker.sent.push(message),
      end: () => {
        worker.ended = true;
      },
    };
  };
  return { client: createWorkerRepairSearch(start, () => time.ms), workers, time };
}

const answerTo = (message: RequestMessage | undefined, candidate: Plan, budget?: number): ReplyMessage => {
  assert.ok(message !== undefined && message.kind !== "cancel");
  const { requestId, baseRevision } = message;
  const { paused, ...found } = repairPlan(candidate, budget);
  return { kind: "answer", requestId, baseRevision, ...found, canResume: paused !== null };
};
const sentTo = (worker: FakeWorker | undefined): RequestMessage | undefined => worker?.sent.at(-1);

/** Resolves to "pending" if the promise has not settled by now. */
const now = (outcome: Promise<SearchOutcome>): Promise<SearchOutcome | "pending"> =>
  Promise.race([outcome, new Promise<"pending">((resolve) => setImmediate(() => resolve("pending")))]);

describe("the page's side of the protocol", () => {
  it("sends the plan with its revision and budget, and measures the time at the boundary", async () => {
    const { client, workers, time } = open();
    assert.equal(workers.length, 0, "no worker before it is needed");
    const outcome = client.search(plan(), 5000);
    const request = sentTo(workers[0]);
    assert.deepEqual(request, {
      kind: "search",
      requestId: "1",
      baseRevision: 3,
      plan: plan(),
      maxExpansions: 5000,
    });
    time.ms = 142;
    workers[0]?.say(answerTo(request, plan()));
    const { paused: _, ...found } = repairPlan(plan());
    assert.deepEqual(await outcome, { ok: true, repair: { ...found, continuation: null }, elapsedMs: 42 });
  });

  it("uses one worker for every search", async () => {
    const { client, workers } = open();
    for (let round = 0; round < 3; round += 1) {
      const outcome = client.search(plan(), 10);
      workers[0]?.say(answerTo(sentTo(workers[0]), plan()));
      assert.ok((await outcome).ok);
    }
    assert.equal(workers.length, 1);
  });

  it("ignores replies to another request or another revision, and still takes the right one", async () => {
    const { client, workers } = open();
    const worker = () => must(workers[0]);
    const first = client.search(plan({ tasks: [] }), 10);
    const late = answerTo(sentTo(worker()), plan({ tasks: [] }));
    const second = client.search(plan(), 10);
    assert.deepEqual(await first, { ok: false, code: "cancelled" });

    const right = answerTo(sentTo(worker()), plan());
    worker().say(late);
    worker().say({ ...right, baseRevision: 2 });
    worker().say({ requestId: "1", baseRevision: 3, kind: "gibberish from an outdated request" });
    assert.equal(await now(second), "pending");
    worker().say(right);
    const outcome = await second;
    assert.ok(outcome.ok && outcome.repair.schedule?.length === 2);
    worker().say(late);
    assert.equal(worker().ended, false);
  });

  it("gives nothing after a cancel, even when the reply arrives afterwards", async () => {
    const { client, workers } = open();
    const outcome = client.search(plan(), 10);
    const reply = answerTo(sentTo(workers[0]), plan());
    client.cancel();
    workers[0]?.say(reply);
    assert.deepEqual(await outcome, { ok: false, code: "cancelled" });
    assert.deepEqual(sentTo(workers[0]), { kind: "cancel", requestId: "1" });
    client.cancel();
    assert.equal(workers[0]?.sent.length, 2, "nothing is left to cancel");
  });

  it("cancels a whole preview, not only the search that is running", async () => {
    const { client, workers } = open();
    const preview = previewRepairs(client, busyPlan(), 50_000);
    workers[0]?.say(answerTo(sentTo(workers[0]), busyPlan()));
    await now(new Promise(() => {}));
    assert.equal(sentTo(workers[0])?.requestId, "2", "the second repair is being searched");
    client.cancel();
    assert.deepEqual(await preview, { ok: false, code: "cancelled" });
    assert.equal(workers[0]?.sent.filter(({ kind }) => kind === "search").length, 2);
  });

  it("goes on without sending the plan again", async () => {
    const { client, workers } = open();
    const first = client.search(busyPlan(), 10);
    workers[0]?.say(answerTo(sentTo(workers[0]), busyPlan(), 10));
    const paused = await first;
    assert.ok(paused.ok && paused.repair.status === "FEASIBLE");
    const continuation = must(paused.repair.continuation);
    assert.deepEqual(continuation, { requestId: "1", plan: busyPlan(), nodesVisited: 10 });

    const second = client.resume(continuation, 90);
    const request = sentTo(workers[0]);
    const expected = { kind: "resume", requestId: "2", baseRevision: 3, pausedRequestId: "1", maxExpansions: 90 };
    assert.deepEqual(request, expected);
    // The worker may have dropped the pause. The same total from the beginning gives the same answer.
    workers[0]?.say({ kind: "nothing_to_resume", requestId: "2", baseRevision: 3 });
    const again = sentTo(workers[0]);
    assert.deepEqual(again, {
      kind: "search",
      requestId: "2",
      baseRevision: 3,
      plan: busyPlan(),
      maxExpansions: 100,
    });
    workers[0]?.say(answerTo(again, busyPlan(), 100));
    const outcome = await second;
    assert.ok(outcome.ok && outcome.repair.nodesVisited === 100);
  });

  it("names a crash, ends the worker and starts another for the next search", async () => {
    const { client, workers } = open();
    const outcome = client.search(plan(), 10);
    const reply = answerTo(sentTo(workers[0]), plan());
    workers[0]?.crash("Out of memory");
    assert.deepEqual(await outcome, { ok: false, code: "worker_failed", message: "Out of memory" });
    assert.equal(workers[0]?.ended, true);

    const next = client.search(plan(), 10);
    assert.equal(workers.length, 2);
    workers[0]?.crash("a late echo of the old worker");
    workers[0]?.say({ ...reply, requestId: "2" });
    assert.equal(await now(next), "pending");
    workers[1]?.say(answerTo(sentTo(workers[1]), plan()));
    assert.ok((await next).ok);
  });

  it("treats a reported failure and an unreadable reply as a broken worker", async () => {
    for (const [data, message] of [
      [{ kind: "failed", requestId: "1", baseRevision: 3, message: "Error: boom" }, "Error: boom"],
      [
        { kind: "answer", requestId: "1", baseRevision: 3, status: "OPTIMAL" },
        "The worker sent a reply that cannot be read.",
      ],
      ["nonsense", "The worker sent a reply that cannot be read."],
    ] as const) {
      const { client, workers } = open();
      const outcome = client.search(plan(), 10);
      workers[0]?.say(data);
      assert.deepEqual(await outcome, { ok: false, code: "worker_failed", message });
      assert.equal(workers[0]?.ended, true);
    }
  });

  it("names a worker that cannot be started", async () => {
    const client = createWorkerRepairSearch(
      () => {
        throw new Error("Refused by policy.");
      },
      () => 0,
    );
    assert.deepEqual(await client.search(plan(), 10), {
      ok: false,
      code: "worker_failed",
      message: "The worker could not be reached. Error: Refused by policy.",
    });
  });
});

describe("both sides together", () => {
  /** Connects the client to the real service, with copied messages and a real event loop between them. */
  const inProcess: StartWorker = (onMessage, onFailure) => {
    let ended = false;
    const deliver = (work: () => void) => setImmediate(() => (ended ? undefined : work()));
    const service = createRepairService(
      (message) => {
        const copy = structuredClone(message);
        deliver(() => onMessage(copy));
      },
      () => new Promise((resolve) => setImmediate(resolve)),
    );
    return {
      post: (message) => {
        const copy = structuredClone(message);
        deliver(() => {
          try {
            service.receive(copy);
          } catch (error) {
            onFailure(String(error));
          }
        });
      },
      end: () => {
        ended = true;
      },
    };
  };

  it("reaches the same answer in pieces as in one go, also after the pause was lost", async () => {
    const client = createWorkerRepairSearch(inProcess, () => 0);
    const whole = await client.search(busyPlan(), 50_000);
    assert.ok(whole.ok && whole.repair.status === "OPTIMAL");
    let outcome = await client.search(busyPlan(), 700);
    for (let round = 0; outcome.ok && outcome.repair.continuation !== null; round += 1) {
      const { continuation } = outcome.repair;
      const lost = round === 1 ? { ...continuation, requestId: "gone" } : continuation;
      outcome = await client.resume(lost, 700);
    }
    assert.deepEqual(outcome, whole);
  });

  it("cancels a hard search and answers the next one", async () => {
    const client = createWorkerRepairSearch(inProcess, () => 0);
    const hard = client.search(crowdedPlan(), 50_000_000);
    await new Promise(setImmediate);
    client.cancel();
    assert.deepEqual(await hard, { ok: false, code: "cancelled" });
    assert.ok((await client.search(plan(), 100)).ok);
  });
});

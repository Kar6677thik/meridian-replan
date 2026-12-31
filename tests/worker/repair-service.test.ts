import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Plan } from "../../src/domain/plan.ts";
import { repairPlan } from "../../src/domain/search.ts";
import { type AnswerMessage, type ReplyMessage, readReply } from "../../src/worker/messages.ts";
import { createRepairService, EXPANSIONS_PER_TURN, MAX_PAUSED_SEARCHES } from "../../src/worker/repair-service.ts";
import { busyPlan, crowdedPlan } from "../crowded-plan.ts";
import { must } from "../oracle.ts";
import { randomPlan, STRATA } from "../random-plans.ts";
import { plan, seededRandom, task } from "../support.ts";

/** Runs the service with turns that the test hands out one by one. */
function open(nextTurn?: () => Promise<void>) {
  const replies: ReplyMessage[] = [];
  const turns: (() => void)[] = [];
  const service = createRepairService(
    (message) => {
      const copy: unknown = structuredClone(message);
      replies.push(must(readReply(copy)));
    },
    nextTurn ?? (() => new Promise((resolve) => turns.push(resolve))),
  );
  /** Lets the search take turns until it stops asking, or until the limit. */
  const run = async (limit = Number.POSITIVE_INFINITY): Promise<number> => {
    let taken = 0;
    for (; taken < limit; taken += 1) {
      await Promise.resolve();
      const turn = turns.shift();
      if (turn === undefined) break;
      turn();
      await Promise.resolve();
      await Promise.resolve();
    }
    return taken;
  };
  const search = (requestId: string, candidate: Plan, maxExpansions: number) =>
    service.receive({
      kind: "search",
      requestId,
      baseRevision: candidate.revision,
      plan: structuredClone(candidate),
      maxExpansions,
    });
  const resume = (requestId: string, pausedRequestId: string, maxExpansions: number, baseRevision = 3) =>
    service.receive({ kind: "resume", requestId, baseRevision, pausedRequestId, maxExpansions });
  return { service, replies, run, search, resume };
}

const answerOf = (reply: ReplyMessage | undefined): AnswerMessage => {
  assert.ok(reply?.kind === "answer", JSON.stringify(reply));
  return reply;
};

describe("the worker's side of the protocol", () => {
  it("echoes both ids and answers exactly as one uninterrupted search, on random plans", async () => {
    const random = seededRandom(808);
    const size = { maxTasks: 9, maxResources: 3, minHorizon: 40, maxHorizon: 90, maxDuration: 25 };
    const seen = new Map<string, number>();
    for (let round = 0; round < 120; round += 1) {
      const candidate = randomPlan(random, size, must(STRATA[round % STRATA.length]));
      const budget = must([0, 1, EXPANSIONS_PER_TURN, 2 * EXPANSIONS_PER_TURN + 7][round % 4]);
      const { replies, run, search } = open();
      search("a", candidate, budget);
      await run();
      const { paused, ...expected } = repairPlan(candidate, budget);
      const ids = { kind: "answer", requestId: "a", baseRevision: candidate.revision };
      assert.deepEqual(replies, [{ ...ids, ...expected, canResume: paused !== null }], JSON.stringify(candidate));
      seen.set(expected.status, (seen.get(expected.status) ?? 0) + 1);
    }
    // A used-up budget must arrive as FEASIBLE or UNKNOWN, and all four must really have been sent.
    assert.deepEqual([...seen.keys()].sort(), ["FEASIBLE", "INFEASIBLE", "OPTIMAL", "UNKNOWN"]);
  });

  it("goes on from a pause to the answer that one large budget gives", async () => {
    const { replies, run, search, resume } = open();
    search("a", busyPlan(), 600);
    await run();
    assert.deepEqual([answerOf(replies[0]).status, answerOf(replies[0]).canResume], ["FEASIBLE", true]);
    resume("b", "a", 50_000);
    await run();
    const { paused: _, ...whole } = repairPlan(busyPlan(), 50_600);
    assert.equal(whole.status, "OPTIMAL");
    assert.deepEqual(replies[1], { kind: "answer", requestId: "b", baseRevision: 3, ...whole, canResume: false });
    resume("c", "a", 10);
    assert.deepEqual(replies[2], { kind: "nothing_to_resume", requestId: "c", baseRevision: 3 });
  });

  it("stops a cancelled search within a turn and never answers it", async () => {
    const { service, replies, run, search } = open();
    search("a", crowdedPlan(), 50_000);
    assert.equal(await run(3), 3);
    service.receive({ kind: "cancel", requestId: "a" });
    assert.ok((await run()) <= 1);
    assert.deepEqual(replies, []);
    search("b", plan(), 100);
    await run();
    assert.deepEqual(
      replies.map(({ requestId }) => requestId),
      ["b"],
    );
  });

  it("ignores a cancel for a search that is not running", async () => {
    const { service, replies, run, search } = open();
    search("b", busyPlan(), 600);
    service.receive({ kind: "cancel", requestId: "a" });
    await run();
    assert.equal(answerOf(replies[0]).requestId, "b");
  });

  it("drops the running search for a newer one", async () => {
    const { replies, run, search } = open();
    search("a", crowdedPlan(), 50_000);
    await run(2);
    search("b", plan(), 100);
    await run();
    assert.deepEqual(
      replies.map(({ requestId }) => requestId),
      ["b"],
    );
  });

  it("keeps the pause when going on from it is cancelled", async () => {
    const { service, replies, run, search, resume } = open();
    search("a", crowdedPlan(), 100);
    await run();
    resume("b", "a", 50_000);
    service.receive({ kind: "cancel", requestId: "b" });
    await run();
    resume("c", "a", 100);
    await run();
    assert.deepEqual(
      replies.map(({ requestId, kind }) => [requestId, kind]),
      [
        ["a", "answer"],
        ["c", "answer"],
      ],
    );
    assert.equal(answerOf(replies[1]).nodesVisited, 200);
  });

  it("holds a few pauses only, and none for an older version of the plan", async () => {
    const { replies, run, search, resume } = open();
    const ids = Array.from({ length: MAX_PAUSED_SEARCHES + 1 }, (_, index) => `s${index}`);
    for (const id of ids) {
      search(id, crowdedPlan(), 5);
      await run();
    }
    resume("x", "s0", 5);
    await run();
    resume("y", "s1", 5);
    await run();
    search("new", { ...crowdedPlan(), revision: 4 }, 5);
    await run();
    resume("z", "s2", 5);
    await run();
    resume("mixed", "new", 5, 3);
    assert.deepEqual(
      replies.slice(ids.length).map(({ requestId, kind }) => [requestId, kind]),
      [
        ["x", "nothing_to_resume"],
        ["y", "answer"],
        ["new", "answer"],
        ["z", "nothing_to_resume"],
        ["mixed", "nothing_to_resume"],
      ],
    );
  });

  it("reports a search that breaks, instead of an answer", async () => {
    const { replies, search } = open(async () => {
      throw new Error("No more turns.");
    });
    search("a", crowdedPlan(), 5000);
    await new Promise(setImmediate);
    assert.deepEqual(replies, [{ kind: "failed", requestId: "a", baseRevision: 3, message: "Error: No more turns." }]);
  });

  it("refuses every message that is not a complete and valid request", () => {
    const { service, replies } = open();
    const request = { kind: "search", requestId: "a", baseRevision: 3, plan: plan(), maxExpansions: 10 };
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const message of [
      null,
      "search",
      [],
      { ...request, kind: "solve" },
      { ...request, requestId: 1 },
      { ...request, baseRevision: 4 },
      { ...request, maxExpansions: -1 },
      { ...request, maxExpansions: 1.5 },
      { ...request, extra: true },
      { ...request, plan: { ...plan(), tasks: "none" } },
      { ...request, plan: { ...plan(), note: "unknown field" } },
      { ...request, plan: plan({ tasks: [task("t1", { predecessorIds: ["t1"] })] }) },
      { ...request, plan: undefined },
      { ...request, plan: cyclic },
      { ...request, plan: { ...plan(), revision: 3n } },
      { kind: "resume", requestId: "b", baseRevision: 3, maxExpansions: 10 },
      { kind: "cancel" },
    ]) {
      assert.throws(() => service.receive(message), /not a valid request/);
    }
    assert.deepEqual(replies, []);
  });
});

describe("readReply", () => {
  const { paused: _, ...found } = repairPlan(
    plan({
      tasks: [
        task("t1", { status: "running", assignment: { start: 990, bundleId: "b1" }, durationMinutes: 60 }),
        task("t2", { assignment: { start: 1010, bundleId: "b1" } }),
        task("t3", { mandatory: false, value: 2, durationMinutes: 60 }),
      ],
    }),
  );
  const reply = { kind: "answer", requestId: "a", baseRevision: 3, ...found, canResume: false };

  it("accepts a real answer, and refuses it once any field at any depth is missing, added or of another type", () => {
    assert.deepEqual(readReply(reply), reply);
    let broken = 0;
    const visit = (path: readonly string[], value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      for (const key of Object.keys(value)) {
        for (const damage of ["remove", "retype"] as const) {
          const copy: unknown = structuredClone(reply);
          let target: unknown = copy;
          for (const step of path) target = Reflect.get(Object(target), step);
          if (damage === "retype") Reflect.set(Object(target), key, { odd: true });
          else if (Array.isArray(target)) continue;
          else Reflect.deleteProperty(Object(target), key);
          assert.equal(readReply(copy), null, `${damage} ${[...path, key].join(".")}`);
          broken += 1;
        }
        visit([...path, key], Reflect.get(value, key));
      }
    };
    visit([], reply);
    assert.ok(broken > 50, `${broken}`);
    assert.equal(readReply({ ...reply, note: "new in a later release" }), null);
  });

  it("refuses a reply whose claims contradict each other", () => {
    const none = { ...reply, schedule: null, objective: null };
    for (const contradiction of [
      { ...reply, canResume: true },
      { ...reply, status: "FEASIBLE" },
      { ...reply, status: "INFEASIBLE" },
      { ...none, status: "OPTIMAL" },
      { ...none, status: "INFEASIBLE", canResume: true },
      { ...none, status: "UNKNOWN" },
      { ...reply, status: "TIMEOUT" },
    ]) {
      assert.equal(readReply(contradiction), null, JSON.stringify(contradiction));
    }
    for (const consistent of [
      { ...reply, status: "FEASIBLE", canResume: true },
      { ...none, status: "INFEASIBLE" },
      { ...none, status: "UNKNOWN", canResume: true },
    ]) {
      assert.deepEqual(readReply(consistent), consistent);
    }
  });
});

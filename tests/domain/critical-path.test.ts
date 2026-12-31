import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { impossibleTasks } from "../../src/domain/critical-path.ts";
import type { Task } from "../../src/domain/plan.ts";
import { requiredTaskIds } from "../../src/domain/schedule.ts";
import { enumerateBest } from "../oracle.ts";
import { randomPlan, STRATA, TINY } from "../random-plans.ts";
import { plan, seededRandom, task } from "../support.ts";

const at = (start: number) => ({ start, bundleId: "b1" });
const found = (...tasks: Task[]): [string, string, string | null][] =>
  impossibleTasks(plan({ tasks })).map(({ taskId, reason, otherTaskId }) => [taskId, reason, otherTaskId]);

describe("impossibleTasks", () => {
  it("measures the longest chain to the minute", () => {
    const chain = (last: number) => [
      task("t3", { predecessorIds: ["t1", "t2"], durationMinutes: last }),
      task("t2", { durationMinutes: 40 }),
      task("t1", { durationMinutes: 10 }),
    ];
    assert.deepEqual(found(...chain(50)), []);
    assert.deepEqual(found(...chain(51)), [["t3", "chain_too_long", null]]);
  });

  it("holds running work to the deadline", () => {
    const running = (durationMinutes: number) =>
      task("t1", { status: "running", assignment: at(990), durationMinutes });
    assert.deepEqual(found(running(100)), []);
    assert.deepEqual(found(running(101)), [["t1", "ends_after_deadline", null]]);
  });

  it("finds pins that cannot be met, and what waits for them", () => {
    const pinned = (start: number, changes: Partial<Task> = {}) =>
      task("t2", { status: "pinned", assignment: at(start), ...changes });
    assert.deepEqual(found(pinned(999), task("t3", { predecessorIds: ["t2"] })), [
      ["t2", "pin_in_the_past", null],
      ["t3", "predecessor_impossible", "t2"],
    ]);
    assert.deepEqual(found(pinned(1071)), [["t2", "ends_after_deadline", null]]);
    assert.deepEqual(found(task("t1"), pinned(1019, { predecessorIds: ["t1"] })), [
      ["t2", "pin_before_predecessor_ends", "t1"],
    ]);
    assert.deepEqual(found(task("t1"), pinned(1020, { predecessorIds: ["t1"] })), []);
  });

  it("does not make started work wait", () => {
    const running = task("t2", { status: "running", assignment: at(1000), predecessorIds: ["t1"] });
    assert.deepEqual(found(task("t1", { durationMinutes: 90 }), running), []);
  });

  it("never calls a task impossible that the best exhaustive schedule keeps", (t) => {
    const random = seededRandom(3);
    let proofs = 0;
    for (let round = 0; round < 800; round += 1) {
      const candidate = randomPlan(random, TINY, STRATA[round % STRATA.length] ?? "pins");
      const impossible = impossibleTasks(candidate).map(({ taskId }) => taskId);
      if (impossible.length === 0) continue;
      const best = enumerateBest(candidate);
      const kept = (best?.schedule ?? []).filter(({ assignment }) => assignment !== null).map(({ taskId }) => taskId);
      assert.ok(!impossible.some((id) => kept.includes(id)), JSON.stringify(candidate));
      if (!impossible.some((id) => requiredTaskIds(candidate).has(id))) continue;
      proofs += 1;
      assert.equal(best, null, JSON.stringify(candidate));
    }
    t.diagnostic(`${proofs} of 800 plans proven infeasible by their chains alone`);
    assert.ok(proofs > 50);
  });
});

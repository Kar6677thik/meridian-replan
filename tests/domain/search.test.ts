import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { narrow, optimisticRanking, toProblem } from "../../src/domain/bounds.ts";
import { checkSchedule } from "../../src/domain/check-schedule.ts";
import { rightShift, seedSchedule } from "../../src/domain/greedy.ts";
import { compareRankings, measureSchedule } from "../../src/domain/objective.ts";
import type { Assignment, Plan, Task } from "../../src/domain/plan.ts";
import { continueRepair, DEFAULT_MAX_EXPANSIONS, type Repair, repairPlan } from "../../src/domain/search.ts";
import { decodeSnapshot, encodeSnapshot } from "../../src/domain/snapshot.ts";
import { enumerateBest, must } from "../oracle.ts";
import { randomPlan, type Size, STRATA, strataOf, TINY } from "../random-plans.ts";
import { plan, resource, seededRandom, task } from "../support.ts";

const at = (start: number, bundleId = "b1"): Assignment => ({ start, bundleId });
const on = (...resourceIds: string[]) => ({ bundles: [{ id: "b1", resourceIds }] });
const optional = (value: number) => ({ mandatory: false, value }) as const;
const FULL: Size = { maxTasks: 12, maxResources: 4, minHorizon: 60, maxHorizon: 120, maxDuration: 30 };

function fixture(name: string): Plan {
  const text = readFileSync(new URL(`../../fixtures/${name}.plan.json`, import.meta.url), "utf8");
  const result = decodeSnapshot(text);
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(encodeSnapshot(result.plan), text, "a fixture is stored exactly as the app would export it");
  return result.plan;
}

/** The starts of a proven answer, after the independent check. A null start is an omission. */
function solve(candidate: Plan): Record<string, number | null> {
  const repair = repairPlan(candidate);
  assert.equal(repair.status, "OPTIMAL");
  return startsOf(candidate, repair);
}

function startsOf(candidate: Plan, { schedule }: Repair): Record<string, number | null> {
  assert.deepEqual(checkSchedule(candidate, must(schedule)).violations, []);
  return Object.fromEntries(must(schedule).map(({ taskId, assignment }) => [taskId, assignment?.start ?? null]));
}

const withoutPause = ({ paused, ...rest }: Repair) => ({ ...rest, isPaused: paused !== null });

describe("repairPlan on worked examples", () => {
  it("keeps two smaller tasks worth 16 instead of one worth 10", () => {
    const candidate = fixture("two-beat-one");
    const repair = repairPlan(candidate);
    // 60 + 45 minutes do not fit into 90, but 45 + 45 do. The tie between them goes to the lower id.
    assert.equal(repair.status, "OPTIMAL");
    assert.deepEqual(startsOf(candidate, repair), { t1: null, t2: 990, t3: 1035 });
    assert.equal(repair.objective?.keptValue, 16);
    assert.deepEqual(repair.objective?.omittedTaskIds, ["t1"]);
    assert.deepEqual(repair.explanation.omitted, [
      {
        taskId: "t1",
        reason: "no_room",
        otherTaskId: null,
        message: '"Full product video" does not fit beside the work that is kept.',
      },
    ]);
  });

  it("moves an unrelated task when a delay leaves no slack", () => {
    const candidate = fixture("no-slack");
    const repair = repairPlan(candidate);
    // Login now ends at 1030, so the recording takes the stage for 20 minutes from 1030 + k at the
    // earliest. The sound check would then end at 1070 or later behind it, past the deadline, so it goes
    // in front: it ends by 1030 + k and starts by 1010 + k. The shifts are 10 + k and at least 30 - k,
    // which is 40 for every k, and the earliest finish picks k = 0.
    assert.equal(repair.status, "OPTIMAL");
    assert.deepEqual(startsOf(candidate, repair), { t1: 985, t2: 1030, t3: 1010, t4: 1010 });
    const { changedCount, totalShiftMinutes, finish } = must(repair.objective);
    assert.deepEqual([changedCount, totalShiftMinutes, finish], [2, 40, 1050]);
    assert.deepEqual(
      repair.explanation.changed.map(({ taskId, reason, otherTaskId }) => [taskId, reason, otherTaskId]),
      [
        ["t2", "waits_for_predecessor", "t1"],
        ["t3", "resource_taken", "t2"],
      ],
    );
  });

  it("keeps history fixed when running work is 15 minutes late", () => {
    const onTime = plan({
      tasks: [
        task("t1", { status: "finished", assignment: at(970) }),
        task("t2", { status: "running", assignment: at(990), durationMinutes: 20 }),
        task("t3", { predecessorIds: ["t2"], assignment: at(1010) }),
        task("t4", { ...on("r2"), predecessorIds: ["t3"], assignment: at(1035) }),
        task("t5", { ...on("r2"), assignment: at(1000) }),
      ],
    });
    assert.deepEqual(solve(onTime), { t1: 970, t2: 990, t3: 1010, t4: 1035, t5: 1000 });
    const late = {
      ...onTime,
      tasks: onTime.tasks.map((entry) => (entry.id === "t2" ? { ...entry, durationMinutes: 35 } : entry)),
    };
    // t2 ends at 1025, so t3 slides by 15. t4 had 5 minutes of slack and slides by 10. t5 stays.
    assert.deepEqual(solve(late), { t1: 970, t2: 990, t3: 1025, t4: 1045, t5: 1000 });
  });

  it("changes nothing in a plan that is still legal, even if work could start sooner", () => {
    const candidate = plan({ tasks: [task("t1", { assignment: at(1030) }), task("t2", { assignment: at(1065) })] });
    const repair = repairPlan(candidate);
    assert.deepEqual(startsOf(candidate, repair), { t1: 1030, t2: 1065 });
    assert.deepEqual(repair.objective?.changedCount, 0);
  });

  it("moves a task back to a start that only counting backwards can find", () => {
    // 1015 is not now, not a baseline start and not the end of anything. It is 1035 minus 20.
    const candidate = plan({
      tasks: [
        task("t1", { assignment: at(1030) }),
        task("t2", { ...on("r2"), status: "pinned", assignment: at(1035), predecessorIds: ["t1"] }),
      ],
    });
    assert.deepEqual(solve(candidate), { t1: 1015, t2: 1035 });
    const beforeDeadline = plan({ deadline: 1053, tasks: [task("t1", { assignment: at(1040) })] });
    assert.deepEqual(solve(beforeDeadline), { t1: 1033 });
    const resources = [resource("r1", { blocked: [{ start: 1047, end: 1090 }] })];
    assert.deepEqual(solve(plan({ resources, tasks: [task("t1", { assignment: at(1030) })] })), { t1: 1027 });
  });

  it("prefers changing fewer tasks to shifting fewer minutes", () => {
    // Sliding t1 and t2 by one minute each would be 2 minutes. Moving t1 alone behind t2 is 41, but one change.
    const resources = [resource("r1", { blocked: [{ start: 1000, end: 1001 }] })];
    const tasks = [task("t1", { assignment: at(1000) }), task("t2", { assignment: at(1020) })];
    assert.deepEqual(solve(plan({ resources, tasks })), { t1: 1040, t2: 1020 });
  });

  it("switches to another alternative when that saves the start", () => {
    const either = { bundles: [...on("r1").bundles, { id: "b2", resourceIds: ["r2"] }] };
    const candidate = plan({
      tasks: [
        task("t1", { status: "running", assignment: at(990), durationMinutes: 40 }),
        task("t2", { ...either, assignment: at(1010) }),
      ],
    });
    const repair = repairPlan(candidate);
    assert.deepEqual(repair.schedule?.[1], { taskId: "t2", assignment: at(1010, "b2") });
    assert.deepEqual([repair.objective?.changedCount, repair.objective?.totalShiftMinutes], [1, 0]);
    assert.equal(
      repair.explanation.changed[0]?.message,
      '"Task t2" uses another alternative because "Task t1" now needs the same resource at that time.',
    );
  });

  it("may leave out what a started task once waited for", () => {
    const candidate = plan({
      deadline: 1030,
      tasks: [
        task("t1", { ...optional(5), assignment: at(980) }),
        task("t2", { status: "running", assignment: at(990), predecessorIds: ["t1"] }),
        task("t3", { predecessorIds: ["t2"], assignment: at(1010) }),
      ],
    });
    assert.deepEqual(solve(candidate), { t1: null, t2: 990, t3: 1010 });
  });

  it("drops an optional pin that cannot be met, and all that waits for it", () => {
    const candidate = plan({
      tasks: [
        task("t1", { ...optional(5), status: "pinned", assignment: at(995) }),
        task("t2", { ...optional(9), predecessorIds: ["t1"] }),
      ],
    });
    const repair = repairPlan(candidate);
    assert.deepEqual(startsOf(candidate, repair), { t1: null, t2: null });
    assert.deepEqual(
      repair.explanation.omitted.map(({ reason }) => reason),
      ["impossible", "impossible"],
    );
  });

  it("answers for a plan without tasks", () => {
    const repair = repairPlan(plan({ tasks: [] }));
    assert.deepEqual([repair.status, repair.schedule, repair.objective?.finish], ["OPTIMAL", [], 1000]);
  });
});

describe("proofs that no plan exists", () => {
  const infeasible = (candidate: Plan): Repair => {
    const repair = repairPlan(candidate);
    assert.deepEqual([repair.status, repair.schedule, repair.paused], ["INFEASIBLE", null, null]);
    return repair;
  };

  it("names running work that ends after the deadline", () => {
    const { explanation } = infeasible(
      plan({ tasks: [task("t1", { status: "running", assignment: at(1000), durationMinutes: 91 })] }),
    );
    assert.deepEqual(
      explanation.blockers.map(({ taskId, reason }) => [taskId, reason]),
      [["t1", "ends_after_deadline"]],
    );
    assert.match(explanation.summary, /^No legal plan exists.*"Task t1" is running and ends after the deadline\.$/);
  });

  it("names a mandatory pin whose start has passed, and does not repeat what waits for it", () => {
    const { explanation } = infeasible(
      plan({
        tasks: [task("t1", { status: "pinned", assignment: at(999) }), task("t2", { predecessorIds: ["t1"] })],
      }),
    );
    assert.deepEqual(
      explanation.blockers.map(({ taskId, reason }) => [taskId, reason]),
      [["t1", "pin_in_the_past"]],
    );
  });

  it("sees at once that mandatory work overfills a resource", () => {
    const tasks = Array.from({ length: 10 }, (_, i) => task(`t${i}`, { durationMinutes: 10 }));
    assert.equal(infeasible(plan({ tasks })).nodesVisited, 0);
    assert.equal(repairPlan(plan({ tasks: tasks.slice(1) })).status, "OPTIMAL");
  });
});

describe("repairPlan against exhaustive enumeration", () => {
  it("agrees on feasibility, objective and schedule for every tiny plan", (t) => {
    const random = seededRandom(20261226);
    const rounds = 1600;
    const strata = new Map<string, number>(STRATA.map((stratum) => [stratum, 0]));
    const statuses = new Map<string, number>();
    const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
    let [better, equal, seeded, stuck] = [0, 0, 0, 0];
    for (let round = 0; round < rounds; round += 1) {
      const candidate = randomPlan(random, TINY, must(STRATA[round % STRATA.length]));
      const text = JSON.stringify(candidate);
      const expected = enumerateBest(candidate);
      const repair = repairPlan(candidate);
      count(statuses, repair.status);
      for (const stratum of strataOf(candidate)) count(strata, stratum);

      assert.equal(repair.status, expected === null ? "INFEASIBLE" : "OPTIMAL", text);
      assert.deepEqual(repair.schedule, expected?.schedule ?? null, text);
      const { problem, domains } = toProblem(candidate);
      const narrowed = narrow(problem, domains, []);
      const bound = narrowed === null ? null : optimisticRanking(problem, narrowed);
      // The bound has to hold by itself, also for windows that nothing has narrowed yet.
      const early = optimisticRanking(problem, domains);
      const seed = seedSchedule(candidate);
      const shifted = rightShift(candidate);
      if (expected === null) {
        assert.deepEqual([seed, shifted], [null, null], text);
        continue;
      }
      const objective = must(repair.objective);
      const { keptValue, changedCount, totalShiftMinutes, finish } = objective;
      const allValue = candidate.tasks.reduce((sum, { value }) => sum + (value ?? 0), 0);
      assert.deepEqual([allValue - keptValue, changedCount, totalShiftMinutes, finish], expected.tiers, text);
      assert.deepEqual(checkSchedule(candidate, expected.schedule).violations, [], text);
      assert.ok(compareRankings(must(bound), objective) <= 0, `the root bound is too strict: ${text}`);
      assert.ok(compareRankings(must(early), objective) <= 0, `the first bound is too strict: ${text}`);
      // In a proven best plan, whatever keeps a task from its old place can always be named.
      assert.ok(!repair.explanation.changed.some(({ reason }) => reason === "no_reason_found"), text);
      assert.equal(repair.explanation.changed.length, changedCount, text);

      if (seed === null) stuck += 1;
      else {
        seeded += 1;
        assert.deepEqual(checkSchedule(candidate, seed).violations, [], text);
      }
      if (shifted === null) continue;
      assert.deepEqual(checkSchedule(candidate, shifted).violations, [], text);
      const order = compareRankings(objective, measureSchedule(candidate, shifted));
      assert.ok(order <= 0, text);
      if (order < 0) better += 1;
      else equal += 1;
    }
    t.diagnostic(`plans: ${rounds}; ${JSON.stringify(Object.fromEntries([...statuses, ...strata]))}`);
    t.diagnostic(`greedy seed: found ${seeded}, stuck on ${stuck} feasible plans`);
    t.diagnostic(`right shift: beaten ${better} times, equalled ${equal} times`);
    for (const [stratum, hits] of strata) assert.ok(hits > rounds / 10, `${stratum} occurred only ${hits} times`);
    assert.ok((statuses.get("INFEASIBLE") ?? 0) > rounds / 10 && (statuses.get("OPTIMAL") ?? 0) > rounds / 2);
    assert.ok(better > 0 && equal > 0);
  });
});

describe("repairPlan on full-size plans", () => {
  it("returns only legal plans, never worse than a right shift, whatever the order of the file", (t) => {
    const random = seededRandom(99);
    const statuses: Record<string, number> = {};
    let better = 0;
    let compared = 0;
    for (let round = 0; round < 80; round += 1) {
      const candidate = randomPlan(random, FULL, must(STRATA[round % STRATA.length]));
      const text = JSON.stringify(candidate);
      const repair = repairPlan(candidate, 3000);
      statuses[repair.status] = (statuses[repair.status] ?? 0) + 1;
      if (repair.schedule !== null) {
        assert.deepEqual(checkSchedule(candidate, repair.schedule).violations, [], text);
        assert.deepEqual(measureSchedule(candidate, repair.schedule), repair.objective, text);
      }
      assert.deepEqual(withoutPause(repairPlan(candidate, 3000)), withoutPause(repair), text);
      const reversed = {
        ...candidate,
        resources: candidate.resources.toReversed(),
        tasks: candidate.tasks.toReversed().map((entry) => ({ ...entry, bundles: entry.bundles.toReversed() })),
      };
      const again = repairPlan(reversed, 3000);
      if (repair.paused === null && again.paused === null) assert.deepEqual(again.objective, repair.objective, text);
      const shifted = rightShift(candidate);
      if (shifted === null) continue;
      assert.deepEqual(checkSchedule(candidate, shifted).violations, [], text);
      const order = compareRankings(must(repair.objective), measureSchedule(candidate, shifted));
      assert.ok(order <= 0, text);
      compared += 1;
      if (order < 0) better += 1;
    }
    t.diagnostic(`statuses at 3,000 expansions: ${JSON.stringify(statuses)}`);
    t.diagnostic(`right shift: beaten ${better} of ${compared} times`);
  });
});

describe("the search budget", () => {
  /** Mandatory work whose old places all collide, so that no budget of a few steps can settle it. */
  const crowded = (deadline: number): Plan =>
    plan({
      deadline,
      tasks: Array.from({ length: 7 }, (_, i) =>
        task(`t${i}`, { durationMinutes: 8 + i, assignment: at(1020 + i), ...on(i % 3 === 0 ? "r1" : "r2") }),
      ),
    });

  it("claims a proof only when the search is finished, for every budget", (t) => {
    const random = seededRandom(5);
    const seen: Record<string, number> = {};
    for (let round = 0; round < 160; round += 1) {
      const candidate = randomPlan(random, { ...FULL, maxTasks: 8 }, must(STRATA[round % STRATA.length]));
      const text = JSON.stringify(candidate);
      const truth = repairPlan(candidate);
      if (truth.paused !== null) continue;
      for (const budget of [0, 1, 2, 5, 20]) {
        const repair = repairPlan(candidate, budget);
        seen[repair.status] = (seen[repair.status] ?? 0) + 1;
        assert.ok(repair.nodesVisited <= budget, text);
        assert.equal(repair.paused === null, repair.status === "OPTIMAL" || repair.status === "INFEASIBLE", text);
        assert.equal(repair.schedule === null, repair.status === "INFEASIBLE" || repair.status === "UNKNOWN", text);
        if (repair.paused === null) assert.deepEqual(withoutPause(repair), withoutPause(truth), text);
        else if (repair.nodesVisited < budget) assert.fail(`stopped early: ${text}`);
      }
    }
    t.diagnostic(`statuses over five small budgets: ${JSON.stringify(seen)}`);
    for (const status of ["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN"]) {
      assert.ok((seen[status] ?? 0) > 0, `${status} must occur`);
    }
  });

  it("gives the same answer in pieces as in one go", () => {
    const candidate = crowded(1090);
    const whole = repairPlan(candidate);
    assert.equal(whole.status, "OPTIMAL");
    assert.ok(whole.nodesVisited > 20, `the example must need several steps, took ${whole.nodesVisited}`);
    for (const piece of [1, 7]) {
      let repair = repairPlan(candidate, piece);
      for (let total = 2 * piece; repair.paused !== null; total += piece) {
        assert.equal(repair.status, "FEASIBLE");
        const before = must(repair.objective);
        // A pause survives being copied, as it would be between a page and its worker.
        repair = continueRepair(structuredClone(repair.paused), piece);
        if (total <= 12 * piece) assert.deepEqual(repair, repairPlan(candidate, total));
        assert.ok(compareRankings(must(repair.objective), before) <= 0);
      }
      assert.deepEqual(repair, whole);
    }
  });

  it("words an unfinished search so that it does not sound final", () => {
    const feasible = repairPlan(crowded(1090), 1);
    assert.equal(feasible.status, "FEASIBLE");
    assert.match(feasible.explanation.summary, /stopped after 1 step and a better one may exist/);
    const unknown = findUnknown();
    assert.equal(unknown.status, "UNKNOWN");
    assert.match(unknown.explanation.summary, /^No plan was found in 0 steps\. One may still exist/);
  });

  function findUnknown(): Repair {
    const random = seededRandom(6);
    for (let round = 0; round < 200; round += 1) {
      const repair = repairPlan(randomPlan(random, FULL, "contention"), 0);
      if (repair.status === "UNKNOWN") return repair;
    }
    return assert.fail("no plan was left undecided without a budget");
  }

  it("refuses a budget that is not a whole number, and a plan that is not valid", () => {
    assert.equal(DEFAULT_MAX_EXPANSIONS, 50_000);
    for (const budget of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => repairPlan(plan(), budget), RangeError);
    }
    const loop: Task = task("t1", { predecessorIds: ["t1"] });
    assert.throws(() => repairPlan(plan({ tasks: [loop] })), /valid plan/);
  });
});

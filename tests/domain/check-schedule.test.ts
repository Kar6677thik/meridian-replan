import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkSchedule } from "../../src/domain/check-schedule.ts";
import type { Assignment, Plan, Task } from "../../src/domain/plan.ts";
import type { Schedule } from "../../src/domain/schedule.ts";
import { isLegal, placesOf } from "../oracle.ts";
import { randomPlan, STRATA, TINY } from "../random-plans.ts";
import { plan, resource, seededRandom, task } from "../support.ts";

const at = (start: number, bundleId = "b1"): Assignment => ({ start, bundleId });
const optional = { mandatory: false, value: 5 } as const;
const codes = (candidate: Plan, places: Record<string, Assignment | null>): string[] =>
  checkSchedule(candidate, toSchedule(places)).violations.map(({ code }) => code);
const toSchedule = (places: Record<string, Assignment | null>): Schedule =>
  Object.entries(places).map(([taskId, assignment]) => ({ taskId, assignment }));
const only = (changes: Partial<Task>, place: Assignment | null, rest: Partial<Plan> = {}): string[] =>
  codes(plan({ tasks: [task("t1", changes)], ...rest }), { t1: place });

describe("checkSchedule", () => {
  it("accepts a legal schedule and lists what it leaves out", () => {
    const candidate = plan({ tasks: [task("t1"), task("t2", optional), task("t3")] });
    const report = checkSchedule(candidate, toSchedule({ t1: at(1000), t2: null, t3: at(1020) }));
    assert.deepEqual(report, { violations: [], omittedTaskIds: ["t2"] });
  });

  it("requires every task to be listed exactly once", () => {
    const candidate = plan({ tasks: [task("t1")] });
    const line = { taskId: "t1", assignment: at(1000) };
    const codesOf = (schedule: Schedule) => checkSchedule(candidate, schedule).violations.map(({ code }) => code);
    assert.deepEqual(codesOf([]), ["unlisted_task"]);
    assert.deepEqual(codesOf([line, line]), ["repeated_task"]);
    assert.deepEqual(codesOf([line, { taskId: "t9", assignment: null }]), ["unknown_task"]);
  });

  it("requires mandatory and started tasks", () => {
    assert.deepEqual(only({}, null), ["required_task_omitted"]);
    assert.deepEqual(only(optional, null), []);
    assert.deepEqual(only({ ...optional, status: "pinned", assignment: at(1000) }, null), []);
    assert.deepEqual(only({ ...optional, status: "running", assignment: at(1000) }, null), ["required_task_omitted"]);
    assert.deepEqual(only({ ...optional, status: "finished", assignment: at(980) }, null), ["required_task_omitted"]);
  });

  it("rejects places that mean nothing", () => {
    assert.deepEqual(only({}, at(1000.5)), ["invalid_start"]);
    assert.deepEqual(only({}, at(Number.NaN)), ["invalid_start"]);
    assert.deepEqual(only({}, at(1000, "b9")), ["unknown_bundle"]);
  });

  it("keeps future work between now and the deadline, to the minute", () => {
    assert.deepEqual(only({}, at(999)), ["starts_before_now"]);
    assert.deepEqual(only({}, at(1070)), []);
    assert.deepEqual(only({}, at(1071)), ["ends_after_deadline"]);
    assert.deepEqual(only({ status: "pinned", assignment: at(999) }, at(999)), ["starts_before_now"]);
  });

  it("still answers when a start is as large as an exact number can be", () => {
    assert.deepEqual(only({}, at(Number.MAX_SAFE_INTEGER)), ["ends_after_deadline"]);
  });

  it("holds a running task to the deadline too", () => {
    const running = { status: "running", assignment: at(990), durationMinutes: 101 } as const;
    assert.deepEqual(only(running, at(990)), ["ends_after_deadline"]);
    assert.deepEqual(only({ ...running, durationMinutes: 100 }, at(990)), []);
  });

  it("does not let a fixed task change its start or its bundle", () => {
    const bundles = ["b1", "b2"].map((id, i) => ({ id, resourceIds: [`r${i + 1}`] }));
    for (const status of ["pinned", "running", "finished"] as const) {
      const start = status === "finished" ? 980 : 1000;
      const fixed = { status, assignment: at(start), bundles };
      assert.deepEqual(only(fixed, at(start)), []);
      assert.deepEqual(only(fixed, at(start + 1)), ["fixed_task_moved"]);
      assert.deepEqual(only(fixed, at(start, "b2")), ["fixed_task_moved"]);
    }
  });

  it("requires predecessors to be kept and to end first", () => {
    const candidate = plan({
      tasks: [
        task("t1", optional),
        task("t2", { ...optional, bundles: [{ id: "b1", resourceIds: ["r2"] }], predecessorIds: ["t1"] }),
      ],
    });
    assert.deepEqual(codes(candidate, { t1: at(1000), t2: at(1020) }), []);
    assert.deepEqual(codes(candidate, { t1: at(1000), t2: at(1019) }), ["starts_before_predecessor_ends"]);
    assert.deepEqual(codes(candidate, { t1: null, t2: at(1020) }), ["predecessor_omitted"]);
    assert.deepEqual(codes(candidate, { t1: at(1000), t2: null }), []);
  });

  it("treats the dependencies of a started task as satisfied", () => {
    for (const status of ["running", "finished"] as const) {
      const start = status === "running" ? 990 : 980;
      const candidate = plan({
        tasks: [
          task("t1", { ...optional, bundles: [{ id: "b1", resourceIds: ["r2"] }] }),
          task("t2", { status, assignment: at(start), predecessorIds: ["t1"] }),
        ],
      });
      assert.deepEqual(codes(candidate, { t1: at(1050), t2: at(start) }), []);
      assert.deepEqual(codes(candidate, { t1: null, t2: at(start) }), []);
    }
  });

  it("finds a shared resource in any bundle, and lets work touch", () => {
    const both = task("t2", { bundles: [{ id: "b1", resourceIds: ["r2", "r1"] }] });
    const candidate = plan({ tasks: [task("t1"), both] });
    assert.deepEqual(codes(candidate, { t1: at(1000), t2: at(1020) }), []);
    assert.deepEqual(codes(candidate, { t1: at(1000), t2: at(1019) }), ["double_booked"]);
    const [clash] = checkSchedule(candidate, toSchedule({ t1: at(1019), t2: at(1000) })).violations;
    assert.deepEqual([clash?.taskId, clash?.otherTaskId], ["t2", "t1"]);
  });

  it("keeps future work off blocked time, but not history", () => {
    const resources = [resource("r1", { blocked: [{ start: 1010, end: 1020 }] })];
    assert.deepEqual(only({}, at(1020), { resources }), []);
    assert.deepEqual(only({}, at(1019), { resources }), ["blocked_time_used"]);
    assert.deepEqual(only({ durationMinutes: 10 }, at(1000), { resources }), []);
    assert.deepEqual(only({ durationMinutes: 11 }, at(1000), { resources }), ["blocked_time_used"]);
    assert.deepEqual(only({ status: "running", assignment: at(1000) }, at(1000), { resources }), []);
  });

  it("agrees with a second set of rules on random candidates, legal and illegal", () => {
    const random = seededRandom(11);
    let legal = 0;
    const rounds = 20_000;
    for (let round = 0; round < rounds; round += 1) {
      const candidate = randomPlan(random, { ...TINY, maxTasks: 3 }, STRATA[round % STRATA.length] ?? "pins");
      const schedule = candidate.tasks.map((entry) => {
        const places = placesOf(candidate, entry);
        // Fixed tasks mostly stay put, or nearly every candidate would fail for that reason alone.
        const stays = entry.status !== "planned" && random(8) > 0;
        return { taskId: entry.id, assignment: stays ? entry.assignment : (places[random(places.length)] ?? null) };
      });
      const expected = isLegal(candidate, schedule);
      if (expected) legal += 1;
      const { violations } = checkSchedule(candidate, schedule);
      assert.equal(violations.length === 0, expected, JSON.stringify({ candidate, schedule, violations }));
    }
    assert.ok(legal > rounds / 10 && legal < rounds / 2, `both outcomes must occur, got ${legal} legal of ${rounds}`);
  });
});

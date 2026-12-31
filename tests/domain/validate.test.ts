import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_START, type Plan, type Task } from "../../src/domain/plan.ts";
import { validatePlan } from "../../src/domain/validate.ts";
import { plan, resource, seededRandom, task } from "../support.ts";

const codes = (candidate: Plan): string[] => validatePlan(candidate).map(({ code }) => code);
const codesFor = (...tasks: Task[]): string[] => codes(plan({ tasks }));
const at = (start: number, bundleId = "b1") => ({ start, bundleId });

describe("validatePlan", () => {
  it("accepts a valid plan, and one with no tasks yet", () => {
    assert.deepEqual(validatePlan(plan()), []);
    assert.deepEqual(validatePlan(plan({ tasks: [], resources: [] })), []);
  });

  it("enforces the limits exactly", () => {
    const tasks = (count: number) => Array.from({ length: count }, (_, i) => task(`t${i}`));
    const resources = (count: number) => Array.from({ length: count }, (_, i) => resource(`r${i}`));
    assert.deepEqual(codes(plan({ tasks: tasks(12) })), []);
    assert.deepEqual(codes(plan({ tasks: tasks(13) })), ["too_many_tasks"]);
    assert.deepEqual(codes(plan({ resources: resources(8) })), []);
    assert.deepEqual(codes(plan({ resources: resources(9) })), ["too_many_resources"]);
    assert.deepEqual(codes(plan({ now: 1000, deadline: 1240 })), []);
    assert.deepEqual(codes(plan({ now: 1000, deadline: 1241 })), ["horizon_too_long"]);
  });

  it("allows a session that crosses midnight", () => {
    assert.deepEqual(codes(plan({ now: 1430, deadline: 1500 })), []);
  });

  it("rejects bad session fields", () => {
    assert.deepEqual(codes(plan({ id: " " })), ["blank_id"]);
    assert.deepEqual(codes(plan({ revision: -1 })), ["invalid_revision"]);
    assert.deepEqual(codes(plan({ now: 0.5 })), ["invalid_time"]);
    assert.deepEqual(codes(plan({ now: 2880, deadline: 2900 })), ["invalid_time"]);
    assert.deepEqual(codes(plan({ deadline: Number.NaN })), ["invalid_time"]);
    assert.deepEqual(codes(plan({ deadline: 999 })), ["deadline_before_now"]);
  });

  it("rejects bad resources", () => {
    const withResource = (changes: object) => codes(plan({ resources: [resource("r1", changes)] }));
    assert.deepEqual(codes(plan({ resources: [resource("r1"), resource("r1")] })), ["duplicate_id"]);
    assert.deepEqual(withResource({ name: "" }), ["blank_name"]);
    assert.deepEqual(withResource({ blocked: [{ start: 10, end: 11 }] }), []);
    assert.deepEqual(withResource({ blocked: [{ start: 10, end: 10 }] }), ["invalid_blocked_interval"]);
    assert.deepEqual(withResource({ blocked: [{ start: -1, end: 10 }] }), ["invalid_blocked_interval"]);
  });

  it("rejects bad task fields", () => {
    assert.deepEqual(codesFor(task("t1"), task("t1")), ["duplicate_id"]);
    assert.deepEqual(codesFor(task("t1", { title: "" })), ["blank_name"]);
    for (const durationMinutes of [0, 1.5, 241, Number.NaN]) {
      assert.deepEqual(codesFor(task("t1", { durationMinutes })), ["invalid_duration"]);
    }
  });

  it("requires a value for optional tasks only", () => {
    assert.deepEqual(codesFor(task("t1", { mandatory: false, value: 1 })), []);
    assert.deepEqual(codesFor(task("t1", { mandatory: false, value: null })), ["invalid_value"]);
    assert.deepEqual(codesFor(task("t1", { mandatory: false, value: 0 })), ["invalid_value"]);
    assert.deepEqual(codesFor(task("t1", { mandatory: false, value: 1_000_001 })), ["invalid_value"]);
    assert.deepEqual(codesFor(task("t1", { mandatory: true, value: 5 })), ["invalid_value"]);
  });

  it("rejects bad bundles", () => {
    const withBundles = (...resourceIds: string[][]) =>
      codesFor(task("t1", { bundles: resourceIds.map((ids, i) => ({ id: `b${i}`, resourceIds: ids })) }));
    assert.deepEqual(withBundles(["r1"], ["r2"], ["r1", "r2"]), []);
    assert.deepEqual(withBundles(), ["no_bundles"]);
    assert.deepEqual(withBundles([]), ["empty_bundle"]);
    assert.deepEqual(withBundles(["r9"]), ["unknown_resource"]);
    assert.deepEqual(withBundles(["r1", "r1"]), ["duplicate_bundle"]);
    assert.deepEqual(withBundles(["r1", "r2"], ["r2", "r1"]), ["duplicate_bundle"]);
  });

  it("rejects missing and repeated predecessors", () => {
    assert.deepEqual(codesFor(task("t1", { predecessorIds: ["t9"] })), ["unknown_predecessor"]);
    assert.deepEqual(codesFor(task("t1"), task("t2", { predecessorIds: ["t1", "t1"] })), ["duplicate_predecessor"]);
  });

  it("shows a closed loop for a cycle, and leaves tasks that only lead to it alone", () => {
    const found = validatePlan(
      plan({
        tasks: [
          task("t1", { predecessorIds: ["t2"] }),
          task("t2", { predecessorIds: ["t4", "t3"] }),
          task("t3", { predecessorIds: ["t2"] }),
          task("t4"),
        ],
      }),
    );
    assert.equal(found.length, 1);
    assert.equal(found[0]?.taskId, "t2");
    assert.match(found[0]?.message ?? "", /"Task t2" after "Task t3" after "Task t2"\.$/);
  });

  it("shows a task that waits for itself once on each side", () => {
    const [found, ...others] = validatePlan(plan({ tasks: [task("t1", { predecessorIds: ["t1"] })] }));
    assert.equal(found?.message, 'These tasks wait for each other: "Task t1" after "Task t1".');
    assert.deepEqual(others, []);
  });

  it("finds a cycle exactly when no execution order exists, on random graphs", () => {
    const random = seededRandom(20261226);
    let cyclic = 0;
    for (let round = 0; round < 500; round += 1) {
      const size = 1 + random(7);
      const tasks = Array.from({ length: size }, (_, i) =>
        task(`t${i}`, {
          predecessorIds: Array.from({ length: size }, (_, j) => `t${j}`).filter(() => random(size) === 0),
        }),
      );
      const expected = !canBeOrdered(tasks);
      if (expected) cyclic += 1;
      assert.equal(codesFor(...tasks).includes("dependency_cycle"), expected, JSON.stringify(tasks));
    }
    assert.ok(cyclic > 50 && cyclic < 450, `the generator must cover both outcomes, got ${cyclic} of 500`);
  });

  it("requires a real place for every task that has started or is pinned", () => {
    for (const status of ["pinned", "running", "finished"] as const) {
      assert.deepEqual(codesFor(task("t1", { status })), ["missing_assignment"]);
    }
    assert.deepEqual(codesFor(task("t1", { assignment: at(1000, "b9") })), ["unknown_bundle"]);
    assert.deepEqual(codesFor(task("t1", { assignment: at(-5) })), ["invalid_time"]);
  });

  it("bounds how far away any start may be, planned ones included", () => {
    assert.equal(MAX_START, 3119);
    assert.deepEqual(codesFor(task("t1", { assignment: at(MAX_START) })), []);
    assert.deepEqual(codesFor(task("t1", { assignment: at(MAX_START + 1) })), ["invalid_time"]);
    assert.deepEqual(codesFor(task("t1", { assignment: at(1000.5) })), ["invalid_time"]);
  });

  it("requires started tasks to agree with the current time", () => {
    const started = (status: "running" | "finished", start: number) =>
      codesFor(task("t1", { status, assignment: at(start) }));
    assert.deepEqual(started("running", 1000), []);
    assert.deepEqual(started("running", 981), []);
    assert.deepEqual(started("running", 980), ["status_contradicts_now"]);
    assert.deepEqual(started("running", 1001), ["status_contradicts_now"]);
    assert.deepEqual(started("finished", 980), []);
    assert.deepEqual(started("finished", 981), ["status_contradicts_now"]);
  });

  it("refuses a pin on blocked time but accepts work that happened there", () => {
    const resources = [resource("r1", { blocked: [{ start: 990, end: 1010 }] })];
    const placed = (status: Task["status"], start: number) =>
      codes(plan({ resources, tasks: [task("t1", { status, assignment: at(start) })] }));
    assert.deepEqual(placed("pinned", 1005), ["pin_on_blocked_time"]);
    assert.deepEqual(placed("pinned", 1010), []);
    assert.deepEqual(placed("running", 995), []);
  });

  it("ignores overlaps between placements that may still move", () => {
    assert.deepEqual(codesFor(task("t1", { assignment: at(1000) }), task("t2", { assignment: at(1000) })), []);
  });

  it("finds fixed overlaps exactly when some minute is double-booked, on random pins", () => {
    const random = seededRandom(7);
    let clashes = 0;
    for (let round = 0; round < 500; round += 1) {
      const pins = Array.from({ length: 2 }, (_, i) => {
        const both = random(3) === 0;
        return task(`t${i}`, {
          durationMinutes: 1 + random(12),
          status: "pinned",
          assignment: at(1000 + random(20)),
          bundles: [{ id: "b1", resourceIds: both ? ["r1", "r2"] : [random(2) === 0 ? "r1" : "r2"] }],
        });
      });
      const expected = isDoubleBooked(pins);
      if (expected) clashes += 1;
      assert.deepEqual(codesFor(...pins), expected ? ["fixed_overlap"] : [], JSON.stringify(pins));
    }
    assert.ok(clashes > 50 && clashes < 450, `the generator must cover both outcomes, got ${clashes} of 500`);
  });
});

/** Repeatedly completes any task whose predecessors are complete. */
function canBeOrdered(tasks: readonly Task[]): boolean {
  const done = new Set<string>();
  for (let pass = 0; pass < tasks.length; pass += 1) {
    for (const { id, predecessorIds } of tasks) {
      if (predecessorIds.every((before) => done.has(before))) done.add(id);
    }
  }
  return done.size === tasks.length;
}

/** Marks every occupied minute one by one, with no interval arithmetic. */
function isDoubleBooked(tasks: readonly Task[]): boolean {
  const occupied = new Set<string>();
  for (const { assignment, bundles, durationMinutes } of tasks) {
    for (const id of bundles[0]?.resourceIds ?? []) {
      for (let minute = 0; minute < durationMinutes; minute += 1) {
        const slot = `${id}@${(assignment?.start ?? 0) + minute}`;
        if (occupied.has(slot)) return true;
        occupied.add(slot);
      }
    }
  }
  return false;
}

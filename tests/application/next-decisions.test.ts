import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countRepairable, type Decision, nextDecisions } from "../../src/application/next-decisions.ts";
import type { Assignment, Plan } from "../../src/domain/plan.ts";
import { plan, resource, task } from "../support.ts";

const at = (start: number): Assignment => ({ start, bundleId: "b1" });
const on = (...resourceIds: string[]) => ({ bundles: [{ id: "b1", resourceIds }] });
const optional = { mandatory: false, value: 5 } as const;
const brief = (candidate: Plan): (string | null)[][] =>
  nextDecisions(candidate).map(({ kind, code, taskId }: Decision) => [kind, code, taskId]);

describe("nextDecisions", () => {
  it("is empty when every task has a place that works", () => {
    const tasks = [task("t1", { assignment: at(1000) }), task("t2", { assignment: at(1020), predecessorIds: ["t1"] })];
    assert.deepEqual(nextDecisions(plan({ tasks })), []);
  });

  it("puts what cannot be saved first, then required work, broken places and optional work", () => {
    const candidate = plan({
      tasks: [
        task("extra", { ...optional, title: "Stickers" }),
        task("late", { ...on("r2"), assignment: at(1080) }),
        task("todo", { title: "Rehearse" }),
        task("over", { status: "running", assignment: at(970) }),
      ],
    });
    assert.deepEqual(brief(candidate), [
      ["invalid", "status_contradicts_now", "over"],
      ["unplaced", "not_placed", "todo"],
      ["broken", "ends_after_deadline", "late"],
      ["optional", "not_placed", "extra"],
    ]);
    assert.deepEqual(
      nextDecisions(candidate).map(({ message }) => message),
      [
        '"Task over" should be over by now. Mark it finished or extend its time.',
        '"Rehearse" has no time yet.',
        '"Task late" would end after the deadline.',
        '"Stickers" is optional and has no time yet. Place it, or leave it out.',
      ],
    );
  });

  it("finds overlaps, wrong order and blocked time, soonest first", () => {
    const candidate = plan({
      resources: [resource("r1"), resource("r2", { blocked: [{ start: 1005, end: 1010 }] })],
      tasks: [
        task("t1", { assignment: at(1040) }),
        task("t2", { assignment: at(1050) }),
        task("t3", { ...on("r2"), assignment: at(1000), predecessorIds: ["t4"] }),
        task("t4", { ...on("r3"), assignment: at(1010) }),
      ],
    });
    const withStage = { ...candidate, resources: [...candidate.resources, resource("r3")] };
    assert.deepEqual(brief(withStage), [
      ["broken", "starts_before_predecessor_ends", "t3"],
      ["broken", "blocked_time_used", "t3"],
      ["broken", "double_booked", "t2"],
    ]);
  });

  it("explains a pin whose time has passed, and tells it from other overdue work", () => {
    const candidate = plan({
      tasks: [
        task("t1", { status: "pinned", assignment: at(999) }),
        task("t2", { ...on("r2"), assignment: at(998) }),
        task("t3", { assignment: at(1030), status: "pinned" }),
      ],
    });
    assert.deepEqual(brief(candidate), [
      ["broken", "starts_before_now", "t2"],
      ["broken", "pin_passed", "t1"],
    ]);
  });

  it("asks for optional work that required work waits for, and says why", () => {
    const candidate = plan({
      tasks: [
        task("t1", { ...optional, title: "Seed data" }),
        task("t2", { title: "Demo", assignment: at(1000), predecessorIds: ["t1"] }),
        task("t3", { ...optional, title: "Extra", predecessorIds: ["t1"] }),
      ],
    });
    const [first, ...rest] = nextDecisions(candidate);
    // The missing predecessor is one decision, not a second complaint about "Demo".
    assert.deepEqual(first, {
      kind: "unplaced",
      code: "not_placed",
      taskId: "t1",
      message: '"Seed data" has no time yet, and "Demo" cannot go without it.',
    });
    assert.deepEqual(
      rest.map(({ kind, taskId }) => [kind, taskId]),
      [["optional", "t3"]],
    );
  });

  it("points at optional work that is placed without what it waits for", () => {
    const tasks = [task("t1", optional), task("t2", { ...optional, assignment: at(1000), predecessorIds: ["t1"] })];
    assert.deepEqual(brief(plan({ tasks })), [
      ["broken", "predecessor_omitted", "t2"],
      ["optional", "not_placed", "t1"],
    ]);
  });

  it("says each thing once when the plan rules and the checker both see it", () => {
    const pinnedTogether = [
      task("t1", { status: "pinned", assignment: at(1000) }),
      task("t2", { status: "pinned", assignment: at(1010) }),
    ];
    assert.deepEqual(brief(plan({ tasks: pinnedTogether })), [["invalid", "fixed_overlap", "t2"]]);
    const resources = [resource("r1", { blocked: [{ start: 1000, end: 1005 }] })];
    assert.deepEqual(brief(plan({ resources, tasks: pinnedTogether.slice(0, 1) })), [
      ["invalid", "pin_on_blocked_time", "t1"],
    ]);
    const nowhere = task("t1", { status: "pinned", assignment: null });
    assert.deepEqual(brief(plan({ tasks: [nowhere] })), [["invalid", "missing_assignment", "t1"]]);
  });

  it("still reports a planned task that overlaps a pin", () => {
    const tasks = [task("t1", { status: "pinned", assignment: at(1000) }), task("t2", { assignment: at(1010) })];
    assert.deepEqual(brief(plan({ tasks })), [["broken", "double_booked", "t2"]]);
  });

  it("names no task when the plan as a whole is at fault", () => {
    assert.deepEqual(brief(plan({ deadline: 999, tasks: [] })), [["invalid", "deadline_before_now", null]]);
  });
});

describe("countRepairable", () => {
  const count = (candidate: Plan): number => countRepairable(nextDecisions(candidate));

  it("counts overruns, overlaps and passed pins, and not work that only lacks a time", () => {
    const tasks = [
      task("t1", { assignment: at(1040) }),
      task("t2", { assignment: at(1050) }),
      task("t3", { ...on("r2"), assignment: at(1080) }),
      task("t4", { ...optional, ...on("r2"), assignment: at(990), status: "pinned" }),
      task("t5"),
      task("t6", optional),
    ];
    assert.equal(count(plan({ tasks })), 3);
    assert.equal(count(plan({ tasks: tasks.slice(4) })), 0);
  });

  it("offers nothing while the plan contradicts itself", () => {
    const tasks = [
      task("t1", { assignment: at(1080) }),
      task("t2", { ...on("r2"), status: "running", assignment: at(970) }),
    ];
    assert.equal(count(plan({ tasks })), 0);
  });
});

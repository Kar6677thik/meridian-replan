import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EditResult, hasUnsavedChanges, unsavedTaskIds } from "../../src/application/edit-result.ts";
import {
  addBundle,
  addDependency,
  addTask,
  removeBundle,
  removeDependency,
  removeTask,
  renameBundle,
  renameTask,
  setDuration,
  setMandatory,
  setOptional,
} from "../../src/application/edit-tasks.ts";
import type { Plan, Task } from "../../src/domain/plan.ts";
import { plan, task } from "../support.ts";
import { edited, refusal, taskAfter } from "./edits.ts";

const running = { status: "running", assignment: { start: 990, bundleId: "b1" } } as const;
const finished = { status: "finished", assignment: { start: 970, bundleId: "b1" } } as const;
const two = {
  bundles: [
    { id: "b1", resourceIds: ["r1"] },
    { id: "b2", resourceIds: ["r1", "r2"] },
  ],
} as const;
const withTask = (changes: Partial<Task>): Plan => plan({ tasks: [task("t1", changes), task("t2")] });

describe("addTask", () => {
  it("adds a mandatory task without a place, and leaves the given plan alone", () => {
    const before = plan({ tasks: [task("t01")] });
    const added = edited(addTask(before, { title: "  Print badges ", durationMinutes: 5, resourceIds: ["r1", "r2"] }));
    assert.deepEqual(added.tasks, [
      task("t01"),
      task("t02", {
        title: "Print badges",
        durationMinutes: 5,
        bundles: [{ id: "b1", resourceIds: ["r1", "r2"] }],
      }),
    ]);
    assert.deepEqual(before, plan({ tasks: [task("t01")] }));
  });

  it("never gives out an id that is in use", () => {
    const before = plan({ tasks: [task("t02"), task("t03")] });
    const added = edited(addTask(before, { title: "New", durationMinutes: 5, resourceIds: ["r1"] }));
    assert.deepEqual(
      added.tasks.map(({ id }) => id),
      ["t02", "t03", "t04"],
    );
  });

  it("names what is wrong with the new task", () => {
    const good = { title: "New", durationMinutes: 5, resourceIds: ["r1"] };
    const full = plan({ tasks: Array.from({ length: 12 }, (_, index) => task(`x${index}`)) });
    assert.equal(refusal(addTask(full, good)), "too_many_tasks");
    assert.equal(refusal(addTask(plan(), { ...good, title: " " })), "blank_name");
    assert.equal(refusal(addTask(plan(), { ...good, title: "x".repeat(201) })), "name_too_long");
    assert.equal(refusal(addTask(plan(), { ...good, durationMinutes: Number.NaN })), "invalid_duration");
    assert.equal(refusal(addTask(plan(), { ...good, resourceIds: [] })), "empty_bundle");
    assert.equal(refusal(addTask(plan(), { ...good, resourceIds: ["r9"] })), "unknown_resource");
  });
});

describe("removeTask", () => {
  it("removes the task and every dependency on it", () => {
    const before = plan({ tasks: [task("t1"), task("t2", { predecessorIds: ["t1", "t3"] }), task("t3")] });
    assert.deepEqual(edited(removeTask(before, "t1")).tasks, [task("t2", { predecessorIds: ["t3"] }), task("t3")]);
  });

  it("keeps recorded work", () => {
    assert.equal(refusal(removeTask(withTask(running), "t1")), "already_started");
    assert.equal(refusal(removeTask(withTask(finished), "t1")), "already_started");
    assert.equal(refusal(removeTask(plan(), "t9")), "unknown_task");
  });
});

describe("renameTask", () => {
  it("changes only the title, without the spaces around it", () => {
    assert.deepEqual(edited(renameTask(plan(), "t1", " Fix <b>login</b> ")).tasks, [
      task("t1", { title: "Fix <b>login</b>" }),
      task("t2"),
    ]);
    assert.equal(taskAfter(renameTask(plan(), "t1", "x".repeat(200)), "t1").title.length, 200);
  });

  it("refuses a blank or endless title and an unknown task", () => {
    assert.equal(refusal(renameTask(plan(), "t1", "  ")), "blank_name");
    assert.equal(refusal(renameTask(plan(), "t1", "x".repeat(201))), "name_too_long");
    assert.equal(refusal(renameTask(plan(), "t9", "New")), "unknown_task");
  });
});

describe("setDuration", () => {
  it("changes an estimate, also of a pinned task", () => {
    assert.equal(taskAfter(setDuration(plan(), "t1", 45), "t1").durationMinutes, 45);
    const pinned = withTask({ status: "pinned", assignment: { start: 1000, bundleId: "b1" } });
    assert.equal(taskAfter(setDuration(pinned, "t1", 45), "t1").durationMinutes, 45);
  });

  it("extends a running task, but not to a time that has passed", () => {
    // Started at 990 and it is 1000, so 10 minutes would have it over by now.
    assert.equal(taskAfter(setDuration(withTask(running), "t1", 11), "t1").durationMinutes, 11);
    assert.equal(refusal(setDuration(withTask(running), "t1", 10)), "already_over");
    assert.equal(refusal(setDuration(withTask(running), "t1", Number.NaN)), "invalid_duration");
  });

  it("refuses impossible minutes, and to rewrite how long finished work took", () => {
    for (const minutes of [0, 241, 1.5, Number.NaN]) {
      assert.equal(refusal(setDuration(plan(), "t1", minutes)), "invalid_duration");
    }
    assert.equal(refusal(setDuration(withTask(finished), "t1", 25)), "already_finished");
  });
});

describe("setOptional and setMandatory", () => {
  it("keep the value and the mandatory mark in step", () => {
    const optional = edited(setOptional(plan(), "t1", 8));
    assert.deepEqual(optional.tasks, [task("t1", { mandatory: false, value: 8 }), task("t2")]);
    assert.deepEqual(edited(setMandatory(optional, "t1")), plan());
  });

  it("refuse a value that is not a whole number from 1", () => {
    for (const value of [0, -1, 2.5, 1_000_001, Number.NaN]) {
      assert.equal(refusal(setOptional(plan(), "t1", value)), "invalid_value");
    }
  });
});

describe("addDependency and removeDependency", () => {
  it("add and remove what a task waits for", () => {
    const waiting = edited(addDependency(plan(), "t2", "t1"));
    assert.deepEqual(waiting.tasks, [task("t1"), task("t2", { predecessorIds: ["t1"] })]);
    assert.deepEqual(edited(removeDependency(waiting, "t2", "t1")), plan());
  });

  it("refuse a loop, a repetition and a task that is not there", () => {
    const waiting = edited(addDependency(plan(), "t2", "t1"));
    assert.equal(refusal(addDependency(waiting, "t1", "t2")), "dependency_cycle");
    assert.equal(refusal(addDependency(plan(), "t1", "t1")), "dependency_cycle");
    assert.equal(refusal(addDependency(waiting, "t2", "t1")), "duplicate_predecessor");
    assert.equal(refusal(addDependency(plan(), "t1", "t9")), "unknown_predecessor");
  });
});

describe("alternatives", () => {
  it("can need several resources at once", () => {
    const added = taskAfter(addBundle(plan(), "t1", ["r1", "r2"]), "t1");
    assert.deepEqual(added.bundles, two.bundles);
  });

  it("must name resources, and differ from the others", () => {
    assert.equal(refusal(addBundle(plan(), "t1", [])), "empty_bundle");
    assert.equal(refusal(addBundle(plan(), "t1", ["r9"])), "unknown_resource");
    assert.equal(refusal(addBundle(withTask(two), "t1", ["r2", "r1"])), "duplicate_bundle");
  });

  it("take the place of the task along when they are renamed", () => {
    const placed = withTask({ ...two, assignment: { start: 1010, bundleId: "b2" } });
    const renamed = taskAfter(renameBundle(placed, "t1", "b2", " both "), "t1");
    assert.deepEqual(
      renamed.bundles.map(({ id }) => id),
      ["b1", "both"],
    );
    assert.deepEqual(renamed.assignment, { start: 1010, bundleId: "both" });
    const other = taskAfter(renameBundle(placed, "t1", "b1", "solo"), "t1");
    assert.deepEqual(other.assignment, { start: 1010, bundleId: "b2" });
  });

  it("need a name of their own", () => {
    assert.equal(refusal(renameBundle(withTask(two), "t1", "b1", " ")), "blank_id");
    assert.equal(refusal(renameBundle(withTask(two), "t1", "b1", "b2")), "duplicate_id");
    assert.equal(refusal(renameBundle(withTask(two), "t1", "b1", "x".repeat(201))), "name_too_long");
    assert.equal(refusal(renameBundle(withTask(two), "t1", "b9", "new")), "unknown_bundle");
  });

  it("can be removed unless the task needs them", () => {
    const placed = withTask({ ...two, assignment: { start: 1010, bundleId: "b2" } });
    assert.deepEqual(taskAfter(removeBundle(placed, "t1", "b1"), "t1").bundles, [two.bundles[1]]);
    assert.equal(refusal(removeBundle(placed, "t1", "b2")), "bundle_in_use");
    assert.equal(refusal(removeBundle(plan(), "t1", "b1")), "only_one_bundle");
    assert.equal(refusal(removeBundle(placed, "t1", "b9")), "unknown_bundle");
  });
});

describe("unsaved changes", () => {
  it("are gone when an edit is taken back by hand", () => {
    const changed = edited(renameTask(plan(), "t1", "New"));
    assert.equal(hasUnsavedChanges(plan(), changed), true);
    assert.equal(hasUnsavedChanges(plan(), edited(renameTask(changed, "t1", "Task t1"))), false);
  });

  it("are listed per task, new tasks included", () => {
    const steps: ((before: Plan) => EditResult)[] = [
      (before) => setDuration(before, "t2", 25),
      (before) => addTask(before, { title: "New", durationMinutes: 5, resourceIds: ["r1"] }),
    ];
    const changed = steps.reduce((before, step) => edited(step(before)), plan());
    assert.deepEqual([...unsavedTaskIds(plan(), changed)], ["t2", "t03"]);
    assert.deepEqual([...unsavedTaskIds(plan(), plan({ now: 1001 }))], []);
  });
});

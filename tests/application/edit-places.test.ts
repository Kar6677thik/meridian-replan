import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clearPlace,
  markNotStarted,
  moveTask,
  pinTask,
  placeTask,
  recordFinished,
  recordRunning,
  switchBundle,
  unpinTask,
} from "../../src/application/edit-places.ts";
import type { Assignment, Plan, Task } from "../../src/domain/plan.ts";
import { plan, resource, task } from "../support.ts";
import { edited, refusal, taskAfter } from "./edits.ts";

const at = (start: number, bundleId = "b1"): Assignment => ({ start, bundleId });
const withTask = (changes: Partial<Task>, rest: Partial<Plan> = {}): Plan =>
  plan({ tasks: [task("t1", changes), task("t2")], ...rest });
const pinned = (start: number) => ({ status: "pinned", assignment: at(start) }) as const;
const running = { status: "running", assignment: at(990) } as const;
const finished = { status: "finished", assignment: at(970) } as const;
const two = {
  bundles: [
    { id: "b1", resourceIds: ["r1"] },
    { id: "b2", resourceIds: ["r2"] },
  ],
} as const;

describe("placeTask", () => {
  it("places a task anywhere from now to the deadline, on one of its alternatives", () => {
    for (const start of [1000, 1090]) {
      assert.deepEqual(edited(placeTask(plan(), "t1", at(start))).tasks, [
        task("t1", { assignment: at(start) }),
        task("t2"),
      ]);
    }
    assert.deepEqual(taskAfter(placeTask(withTask(two), "t1", at(1010, "b2")), "t1").assignment, at(1010, "b2"));
  });

  it("allows an overlap, which the next decisions then list", () => {
    const placed = edited(placeTask(withTask({ assignment: at(1000) }), "t2", at(1000)));
    assert.deepEqual(
      placed.tasks.map(({ assignment }) => assignment?.start),
      [1000, 1000],
    );
  });

  it("refuses the past, times after the deadline and alternatives the task lacks", () => {
    for (const start of [999, 1091, 1000.5, Number.NaN]) {
      assert.equal(refusal(placeTask(plan(), "t1", at(start))), "outside_session");
    }
    assert.equal(refusal(placeTask(plan(), "t1", at(1000, "b2"))), "unknown_bundle");
    assert.equal(refusal(placeTask(plan(), "t9", at(1000))), "unknown_task");
  });

  it("does not move a commitment or a fact", () => {
    assert.equal(refusal(placeTask(withTask(pinned(1010)), "t1", at(1020))), "task_pinned");
    assert.equal(refusal(placeTask(withTask(running), "t1", at(1020))), "already_started");
    assert.equal(refusal(placeTask(withTask(finished), "t1", at(1020))), "already_started");
  });
});

describe("moveTask", () => {
  const startAfter = (start: number, minutes: number): number | undefined =>
    taskAfter(moveTask(withTask({ assignment: at(start) }), "t1", minutes), "t1").assignment?.start;

  it("moves by exactly the minutes asked for", () => {
    assert.deepEqual(
      [1, 5, -1, -5].map((minutes) => startAfter(1010, minutes)),
      [1011, 1015, 1009, 1005],
    );
  });

  it("stops at the current time and at the deadline, and then says so", () => {
    assert.equal(startAfter(1003, -5), 1000);
    assert.equal(startAfter(1088, 5), 1090);
    assert.equal(refusal(moveTask(withTask({ assignment: at(1000) }), "t1", -1)), "outside_session");
    assert.equal(refusal(moveTask(withTask({ assignment: at(1090) }), "t1", 1)), "outside_session");
  });

  it("brings an overdue task to now, but never further into the past", () => {
    assert.equal(startAfter(980, 1), 1000);
    assert.equal(refusal(moveTask(withTask({ assignment: at(980) }), "t1", -1)), "outside_session");
  });

  it("puts a task without a place at the current time on its first alternative", () => {
    assert.deepEqual(taskAfter(moveTask(withTask(two), "t1", 5), "t1").assignment, at(1000));
    assert.deepEqual(taskAfter(moveTask(withTask(two), "t1", -1), "t1").assignment, at(1000));
  });

  it("does not move a commitment or a fact", () => {
    assert.equal(refusal(moveTask(withTask(pinned(1010)), "t1", 1)), "task_pinned");
    assert.equal(refusal(moveTask(withTask(running), "t1", 1)), "already_started");
  });
});

describe("switchBundle", () => {
  it("goes round the alternatives and keeps the start", () => {
    const first = edited(switchBundle(withTask({ ...two, assignment: at(1010) }), "t1"));
    assert.deepEqual(first.tasks[0]?.assignment, at(1010, "b2"));
    assert.deepEqual(taskAfter(switchBundle(first, "t1"), "t1").assignment, at(1010));
  });

  it("needs a place, a choice and a task that may move", () => {
    assert.equal(refusal(switchBundle(withTask(two), "t1")), "not_placed");
    assert.equal(refusal(switchBundle(withTask({ assignment: at(1010) }), "t1")), "only_one_bundle");
    assert.equal(refusal(switchBundle(withTask({ ...two, ...pinned(1010) }), "t1")), "task_pinned");
  });
});

describe("clearPlace", () => {
  it("takes the time away again", () => {
    assert.deepEqual(edited(clearPlace(withTask({ assignment: at(1010) }), "t1")), plan());
  });

  it("needs a place that is not fixed", () => {
    assert.equal(refusal(clearPlace(plan(), "t1")), "not_placed");
    assert.equal(refusal(clearPlace(withTask(pinned(1010)), "t1")), "task_pinned");
    assert.equal(refusal(clearPlace(withTask(finished), "t1")), "already_started");
  });
});

describe("pinTask and unpinTask", () => {
  it("fix a task where it is, and let it go again without moving it", () => {
    const placed = withTask({ assignment: at(1010) });
    const fixed = edited(pinTask(placed, "t1"));
    assert.deepEqual(fixed.tasks[0], task("t1", pinned(1010)));
    assert.deepEqual(edited(unpinTask(fixed, "t1")), placed);
  });

  it("need a place that has not passed", () => {
    assert.equal(refusal(pinTask(plan(), "t1")), "not_placed");
    assert.equal(refusal(pinTask(withTask({ assignment: at(999) }), "t1")), "outside_session");
    assert.equal(taskAfter(pinTask(withTask({ assignment: at(1000) }), "t1"), "t1").status, "pinned");
    assert.equal(refusal(pinTask(withTask(running), "t1")), "already_started");
    assert.equal(refusal(unpinTask(withTask(running), "t1")), "already_started");
  });

  it("refuse a pin that cannot coexist with another one or with blocked time", () => {
    const clash = plan({ tasks: [task("t1", { assignment: at(1010) }), task("t2", pinned(1029))] });
    assert.equal(refusal(pinTask(clash, "t1")), "fixed_overlap");
    const resources = [resource("r1", { blocked: [{ start: 1029, end: 1035 }] }), resource("r2")];
    assert.equal(refusal(pinTask(withTask({ assignment: at(1010) }, { resources }), "t1")), "pin_on_blocked_time");
  });

  it("do not hold a pin responsible for a conflict between others", () => {
    const tasks = [
      task("t1", pinned(1000)),
      task("t2", pinned(1010)),
      task("t3", { bundles: [{ id: "b1", resourceIds: ["r2"] }], assignment: at(1000) }),
    ];
    assert.equal(taskAfter(pinTask(plan({ tasks }), "t3"), "t3").status, "pinned");
  });
});

describe("recordRunning", () => {
  it("records a start up to now, also over a pin", () => {
    assert.deepEqual(taskAfter(recordRunning(plan(), "t1", at(1000)), "t1"), {
      ...task("t1"),
      status: "running",
      assignment: at(1000),
    });
    assert.equal(taskAfter(recordRunning(withTask(pinned(1010)), "t1", at(995)), "t1").assignment?.start, 995);
  });

  it("refuses the future, an estimate that has run out and unusable input", () => {
    assert.equal(refusal(recordRunning(plan(), "t1", at(1001))), "in_the_future");
    assert.equal(refusal(recordRunning(plan(), "t1", at(980))), "already_over");
    assert.equal(taskAfter(recordRunning(plan(), "t1", at(981)), "t1").status, "running");
    assert.equal(refusal(recordRunning(plan(), "t1", at(Number.NaN))), "invalid_time");
    assert.equal(refusal(recordRunning(plan(), "t1", at(990, "b9"))), "unknown_bundle");
  });
});

describe("recordFinished", () => {
  it("records the actual times, which give the duration", () => {
    assert.deepEqual(taskAfter(recordFinished(withTask(running), "t1", at(985), 1000), "t1"), {
      ...task("t1"),
      status: "finished",
      assignment: at(985),
      durationMinutes: 15,
    });
  });

  it("refuses an end that is in the future or not after the start", () => {
    assert.equal(refusal(recordFinished(plan(), "t1", at(990), 1001)), "in_the_future");
    assert.equal(refusal(recordFinished(plan(), "t1", at(1001), 1002)), "in_the_future");
    assert.equal(refusal(recordFinished(plan(), "t1", at(990), 990)), "invalid_duration");
    assert.equal(refusal(recordFinished(plan(), "t1", at(759), 1000)), "invalid_duration");
    assert.equal(refusal(recordFinished(plan(), "t1", at(990), Number.NaN)), "invalid_duration");
    assert.equal(refusal(recordFinished(plan(), "t1", at(990, "b9"), 995)), "unknown_bundle");
  });
});

describe("markNotStarted", () => {
  it("takes back a mistaken record, and nothing else", () => {
    assert.deepEqual(edited(markNotStarted(withTask(running), "t1")), plan());
    assert.deepEqual(edited(markNotStarted(withTask(finished), "t1")), plan());
    assert.equal(refusal(markNotStarted(withTask(pinned(1010)), "t1")), "not_started");
  });
});

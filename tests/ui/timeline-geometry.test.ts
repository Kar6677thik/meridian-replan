import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dayBoundaries,
  focusOrder,
  layOutTimeline,
  percentAt,
  spanOf,
  suggestedTasks,
  tickMinutes,
  timelineRange,
} from "../../src/ui/timeline-geometry.ts";
import { plan, resource, task } from "../support.ts";

const at = (start: number) => ({ assignment: { start, bundleId: "b1" } });
const on = (...resourceIds: string[]) => ({ bundles: [{ id: "b1", resourceIds }] });

describe("timelineRange", () => {
  it("runs from now to the deadline when all work fits", () => {
    assert.deepEqual(timelineRange(plan({ tasks: [task("t1", at(1000)), task("t2")] })), { start: 1000, end: 1090 });
  });

  it("grows to show recorded history and work past the deadline", () => {
    const tasks = [task("t1", { ...at(970), status: "finished" }), task("t2", at(1085))];
    assert.deepEqual(timelineRange(plan({ tasks })), { start: 970, end: 1105 });
  });

  it("does not grow without limit for a start that is far away", () => {
    const tasks = [task("t1", at(0)), task("t2", at(Number.MAX_SAFE_INTEGER))];
    assert.deepEqual(timelineRange(plan({ tasks })), { start: 760, end: 1330 });
  });

  it("never becomes empty, even at or after the deadline", () => {
    assert.deepEqual(timelineRange(plan({ now: 1090 })), { start: 1090, end: 1105 });
    assert.deepEqual(timelineRange(plan({ now: 1200 })), { start: 1200, end: 1215 });
  });
});

describe("positions", () => {
  const range = { start: 1000, end: 1080 };

  it("grow evenly with the minutes", () => {
    assert.deepEqual(
      [1000, 1020, 1040, 1080].map((minute) => percentAt(range, minute)),
      [0, 25, 50, 100],
    );
    assert.deepEqual(spanOf(range, { start: 1020, end: 1040 }), { left: 25, width: 25 });
  });

  it("stay inside the axis", () => {
    assert.deepEqual([percentAt(range, 900), percentAt(range, 2000)], [0, 100]);
    assert.deepEqual(spanOf(range, { start: 980, end: 1020 }), { left: 0, width: 25 });
    assert.deepEqual(spanOf(range, { start: 1060, end: 1100 }), { left: 75, width: 25 });
  });
});

describe("tickMinutes", () => {
  it("marks the quarter hours of the clock, but not the end", () => {
    assert.deepEqual(tickMinutes({ start: 1000, end: 1035 }), [1005, 1020]);
    assert.deepEqual(tickMinutes({ start: 1005, end: 1021 }), [1005, 1020]);
  });
});

describe("dayBoundaries", () => {
  it("names the midnight that a session crosses", () => {
    assert.deepEqual(dayBoundaries({ start: 1430, end: 1475 }), [{ minute: 1440, label: "Midnight, day 2 begins" }]);
    assert.deepEqual(dayBoundaries({ start: 2870, end: 2890 }), [{ minute: 2880, label: "Midnight, day 3 begins" }]);
  });

  it("is empty when the session only touches midnight", () => {
    assert.deepEqual(dayBoundaries({ start: 1350, end: 1440 }), []);
    assert.deepEqual(dayBoundaries({ start: 1440, end: 1500 }), []);
    assert.equal(dayBoundaries({ start: 1439, end: 1441 }).length, 1);
  });
});

describe("layOutTimeline", () => {
  it("has a row for every resource and lists what has no place", () => {
    const { rows, unplaced } = layOutTimeline(plan({ tasks: [task("t1"), task("t2", at(1000))] }));
    assert.deepEqual(
      rows.map(({ resource: { id }, blocks, laneCount }) => [id, blocks.map(({ task: { id } }) => id), laneCount]),
      [
        ["r1", ["t2"], 1],
        ["r2", [], 1],
      ],
    );
    assert.deepEqual(
      unplaced.map(({ id }) => id),
      ["t1"],
    );
  });

  it("draws overlapping work in lanes and lets work that touches share one", () => {
    const tasks = [task("t1", at(1000)), task("t2", at(1010)), task("t3", at(1020)), task("t4", at(1030))];
    const [row] = layOutTimeline(plan({ tasks })).rows;
    assert.deepEqual(
      row?.blocks.map(({ task: { id }, lane }) => [id, lane]),
      [
        ["t1", 0],
        ["t2", 1],
        ["t3", 0],
        ["t4", 1],
      ],
    );
    assert.equal(row?.laneCount, 2);
  });

  it("shows a task on every resource it uses, but lets the keyboard visit it once", () => {
    const tasks = [
      task("t1"),
      task("t2", { ...on("r2", "r1"), ...at(1030) }),
      task("t3", at(1000)),
      task("t4", { ...on("r2"), ...at(1000) }),
    ];
    const layout = layOutTimeline(plan({ resources: [resource("r1"), resource("r2")], tasks }));
    assert.deepEqual(
      layout.rows.map(({ blocks }) => blocks.map(({ task: { id }, primary }) => [id, primary])),
      [
        [
          ["t3", true],
          ["t2", true],
        ],
        [
          ["t4", true],
          ["t2", false],
        ],
      ],
    );
    assert.deepEqual(focusOrder(layout), ["t3", "t2", "t4", "t1"]);
  });
});

describe("suggestedTasks", () => {
  it("copies only the tasks that would get another place, and leaves the plan alone", () => {
    const shown = plan({ tasks: [task("t1", at(1000)), task("t2", at(1020)), task("t3")] });
    const place = (start: number) => ({ start, bundleId: "b1" });
    const change = { title: "", losesPin: false, reason: null };
    const tasks = suggestedTasks(shown, [
      { ...change, taskId: "t1", kind: "left_out", from: place(1000), to: null },
      { ...change, taskId: "t2", kind: "moved", from: place(1020), to: place(1040) },
      { ...change, taskId: "t3", kind: "placed", from: null, to: place(1000) },
    ]);
    assert.deepEqual(tasks, [task("t2", at(1040)), task("t3", at(1000))]);
    assert.equal(shown.tasks[1]?.assignment?.start, 1020);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clockTime, describeTask } from "../../src/ui/describe-plan.ts";
import { plan, resource, task } from "../support.ts";

describe("clockTime", () => {
  it("shows minutes as clock time and names every day but the first", () => {
    const shown = [0, 9, 990, 1439, 1440, 1450, 2880].map(clockTime);
    assert.deepEqual(shown, ["00:00", "00:09", "16:30", "23:59", "00:00 (day 2)", "00:10 (day 2)", "00:00 (day 3)"]);
  });
});

describe("describeTask", () => {
  const maya = resource("r1", { name: "Maya" });
  const stage = resource("r2", { name: "Main stage" });
  const first = task("t1", { title: "Fix login", status: "pinned", assignment: { start: 1005, bundleId: "b1" } });

  it("names people and tasks instead of ids", () => {
    const second = task("t2", { predecessorIds: ["t1"] });
    const shown = plan({ resources: [maya, stage], tasks: [first, second] });
    assert.deepEqual(describeTask(first, shown), ["20 min", "Maya", "must be done", "pinned to 16:45 on Maya"]);
    assert.deepEqual(describeTask(second, shown), ["20 min", "Maya", "after Fix login", "must be done", "no time yet"]);
  });

  it("shows alternatives, the value of optional work and the alternative in use", () => {
    const either = task("t3", {
      mandatory: false,
      value: 8,
      bundles: [
        { id: "b1", resourceIds: ["r1"] },
        { id: "b2", resourceIds: ["r1", "r2"] },
      ],
      assignment: { start: 1440, bundleId: "b2" },
    });
    assert.deepEqual(describeTask(either, plan({ resources: [maya, stage], tasks: [either] })), [
      "20 min",
      "Maya or Maya with Main stage",
      "optional, worth 8",
      "planned for 00:00 (day 2) on Maya with Main stage",
    ]);
  });
});

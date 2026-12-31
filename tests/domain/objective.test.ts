import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareRankings, measureSchedule, type Ranking } from "../../src/domain/objective.ts";
import type { Assignment, Plan } from "../../src/domain/plan.ts";
import { plan, task } from "../support.ts";

const at = (start: number, bundleId = "b1"): Assignment => ({ start, bundleId });
const measure = (candidate: Plan, places: Record<string, Assignment | null>) =>
  measureSchedule(
    candidate,
    Object.entries(places).map(([taskId, assignment]) => ({ taskId, assignment })),
  );
const ranking = (changes: Partial<Ranking> = {}): Ranking => ({
  keptValue: 10,
  changedCount: 2,
  totalShiftMinutes: 20,
  finish: 1050,
  placements: [{ taskId: "t1", start: 1000, bundleId: "b1" }],
  ...changes,
});

describe("measureSchedule", () => {
  it("adds up values, changes and shifts, and lists omitted tasks", () => {
    const optional = { mandatory: false, assignment: at(1040) } as const;
    const candidate = plan({
      tasks: [
        task("t5", { ...optional, value: 3 }),
        task("t4", { ...optional, value: 7 }),
        task("t3", { assignment: at(1000) }),
        task("t2", { assignment: at(1010) }),
        task("t1", { assignment: at(1020) }),
      ],
    });
    const objective = measure(candidate, {
      t1: at(1005),
      t2: at(1010, "b2"),
      t3: at(1000),
      t4: at(1050, "b2"),
      t5: null,
    });
    assert.deepEqual(objective, {
      keptValue: 7,
      changedCount: 3,
      totalShiftMinutes: 25,
      finish: 1070,
      placements: [
        { taskId: "t1", start: 1005, bundleId: "b1" },
        { taskId: "t2", start: 1010, bundleId: "b2" },
        { taskId: "t3", start: 1000, bundleId: "b1" },
        { taskId: "t4", start: 1050, bundleId: "b2" },
      ],
      omittedTaskIds: ["t5"],
    });
  });

  it("does not count a task without a baseline as moved", () => {
    const { changedCount, totalShiftMinutes } = measure(plan({ tasks: [task("t1")] }), { t1: at(1070) });
    assert.deepEqual([changedCount, totalShiftMinutes], [0, 0]);
  });

  it("finishes no earlier than now", () => {
    const finished = task("t1", { status: "finished", assignment: at(900) });
    assert.equal(measure(plan({ tasks: [finished] }), { t1: at(900) }).finish, 1000);
    assert.equal(measure(plan({ tasks: [] }), {}).finish, 1000);
  });
});

describe("compareRankings", () => {
  const isBetter = (better: Partial<Ranking>, worse: Partial<Ranking>): void => {
    assert.ok(compareRankings(ranking(better), ranking(worse)) < 0);
    assert.ok(compareRankings(ranking(worse), ranking(better)) > 0);
  };

  it("lets each tier outweigh all the later ones together", () => {
    const worst = [
      { taskId: "t9", start: 9999, bundleId: "b9" },
      { taskId: "t99", start: 9999, bundleId: "b9" },
    ];
    isBetter({ keptValue: 11, changedCount: 9, totalShiftMinutes: 999, finish: 9999, placements: worst }, {});
    isBetter({ changedCount: 1, totalShiftMinutes: 999, finish: 9999, placements: worst }, {});
    isBetter({ totalShiftMinutes: 19, finish: 9999, placements: worst }, {});
    isBetter({ finish: 1049, placements: worst }, {});
  });

  it("settles ties by all ids, then all starts, then all bundles", () => {
    const pair = (...places: [string, number, string][]): Partial<Ranking> => ({
      placements: places.map(([taskId, start, bundleId]) => ({ taskId, start, bundleId })),
    });
    isBetter(pair(["a", 9, "b9"], ["b", 9, "b9"]), pair(["a", 1, "b1"], ["c", 1, "b1"]));
    isBetter(pair(["a", 1, "b9"], ["b", 9, "b9"]), pair(["a", 2, "b1"], ["b", 1, "b1"]));
    isBetter(pair(["a", 1, "b9"], ["b", 1, "b1"]), pair(["a", 1, "b1"], ["b", 2, "b1"]));
    isBetter(pair(["a", 1, "b1"], ["b", 1, "b9"]), pair(["a", 1, "b2"], ["b", 1, "b1"]));
    isBetter(pair(["a", 1, "b1"]), pair(["a", 1, "b1"], ["b", 1, "b1"]));
    assert.equal(compareRankings(ranking(), ranking()), 0);
  });

  it("orders ids by code units, not by a language's alphabet", () => {
    const id = (taskId: string): Partial<Ranking> => ({ placements: [{ taskId, start: 1000, bundleId: "b1" }] });
    isBetter(id("Z"), id("a"));
    isBetter(id("z"), id("ä"));
    isBetter(id("t10"), id("t9"));
  });
});

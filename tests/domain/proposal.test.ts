import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkSchedule } from "../../src/domain/check-schedule.ts";
import { compareRankings, measureSchedule } from "../../src/domain/objective.ts";
import type { Plan } from "../../src/domain/plan.ts";
import {
  conditionsAgainst,
  describeChanges,
  restoreChoices,
  scheduleOf,
  underCondition,
  withSchedule,
} from "../../src/domain/proposal.ts";
import { repairPlan } from "../../src/domain/search.ts";
import { validatePlan } from "../../src/domain/validate.ts";
import { enumerateBest, must } from "../oracle.ts";
import { randomPlan, STRATA, TINY } from "../random-plans.ts";
import { plan, seededRandom, task } from "../support.ts";

const at = (start: number, bundleId = "b1") => ({ start, bundleId });
const optional = (value: number) => ({ mandatory: false, value }) as const;

/** t1 is running late. t2 moves, t3 gets its first place, t4 loses its pin and its place, t5 never had one. */
const before = (): Plan =>
  plan({
    tasks: [
      task("t1", { status: "running", assignment: at(990), durationMinutes: 30 }),
      task("t2", { assignment: at(1010) }),
      task("t3"),
      task("t4", { ...optional(3), status: "pinned", assignment: at(1025) }),
      task("t5", optional(1)),
    ],
  });
const schedule = [
  { taskId: "t1", assignment: at(990) },
  { taskId: "t2", assignment: at(1020) },
  { taskId: "t3", assignment: at(1040) },
  { taskId: "t4", assignment: null },
  { taskId: "t5", assignment: null },
];

describe("accepting a schedule", () => {
  it("makes its places the baseline and drops the pin of a task that is left out", () => {
    const accepted = withSchedule(before(), schedule);
    assert.deepEqual(scheduleOf(accepted), schedule);
    assert.deepEqual(
      accepted.tasks.map(({ status }) => status),
      ["running", "planned", "planned", "planned", "planned"],
    );
    assert.deepEqual(validatePlan(accepted), []);
  });

  it("lists exactly what changes, with old and new places", () => {
    const why = {
      changed: [
        {
          taskId: "t2",
          from: at(1010),
          to: at(1020),
          reason: "resource_taken",
          otherTaskId: "t1",
          message: "It moves.",
        } as const,
      ],
      omitted: [{ taskId: "t4", reason: "no_room", otherTaskId: null, message: "It does not fit." } as const],
    };
    const line = { losesPin: false, reason: null };
    assert.deepEqual(describeChanges(before(), schedule, why), [
      { ...line, taskId: "t2", title: "Task t2", kind: "moved", from: at(1010), to: at(1020), reason: "It moves." },
      { ...line, taskId: "t3", title: "Task t3", kind: "placed", from: null, to: at(1040) },
      {
        taskId: "t4",
        title: "Task t4",
        kind: "left_out",
        from: at(1025),
        to: null,
        losesPin: true,
        reason: "It does not fit.",
      },
    ]);
  });

  it("counts a changed alternative at the same start as a move", () => {
    const bundles = [
      { id: "b1", resourceIds: ["r1"] },
      { id: "b2", resourceIds: ["r2"] },
    ];
    const candidate = plan({ tasks: [task("t1", { bundles, assignment: at(1010) })] });
    const moved = [{ taskId: "t1", assignment: at(1010, "b2") }];
    const [change] = describeChanges(candidate, moved, { changed: [], omitted: [] });
    assert.deepEqual([change?.kind, change?.from, change?.to], ["moved", at(1010), at(1010, "b2")]);
  });
});

describe("what a second repair could do differently", () => {
  it("asks for left-out work by value, then for moved work by shift", () => {
    const candidate = plan({
      tasks: [
        task("a", { assignment: at(1000) }),
        task("b", { assignment: at(1000) }),
        task("c", { assignment: at(1000) }),
        task("d", optional(2)),
        task("e", optional(5)),
        task("f", optional(5)),
      ],
    });
    const places = new Map([
      ["a", 1003],
      ["b", 1000],
      ["c", 1009],
    ]);
    const objective = measureSchedule(
      candidate,
      candidate.tasks.map(({ id }) => {
        const start = places.get(id);
        return { taskId: id, assignment: start === undefined ? null : at(start) };
      }),
    );
    assert.deepEqual(
      conditionsAgainst(candidate, objective).map(({ kind, taskId }) => `${kind} ${taskId}`),
      ["keeps e", "keeps f", "keeps d", "holds c", "holds a"],
    );
  });

  it("allows exactly the plan's own schedules that meet the condition, on tiny plans", () => {
    const random = seededRandom(77);
    const seen = { keeps: 0, holds: 0, impossible: 0 };
    for (let round = 0; round < 600; round += 1) {
      const candidate = randomPlan(random, TINY, must(STRATA[round % STRATA.length]));
      const { objective } = repairPlan(candidate);
      if (objective === null) continue;
      for (const condition of conditionsAgainst(candidate, objective)) {
        const variant = underCondition(candidate, condition);
        const text = JSON.stringify({ candidate, condition });
        if (validatePlan(variant).length > 0) continue;
        // The enumeration knows nothing about conditions: it solves the variant as a plan of its own.
        const best = enumerateBest(variant);
        if (best === null) {
          seen.impossible += 1;
          continue;
        }
        seen[condition.kind] += 1;
        assert.deepEqual(checkSchedule(candidate, best.schedule).violations, [], text);
        assert.ok(compareRankings(objective, measureSchedule(candidate, best.schedule)) < 0, text);
        const place = must(best.schedule.find(({ taskId }) => taskId === condition.taskId)).assignment;
        assert.ok(place !== null, text);
        const old = candidate.tasks.find(({ id }) => id === condition.taskId)?.assignment;
        if (condition.kind === "holds") assert.deepEqual(place, old, text);
      }
    }
    assert.ok(Math.min(seen.keeps, seen.holds, seen.impossible) > 10, JSON.stringify(seen));
  });
});

describe("restoreChoices", () => {
  it("brings back places, pins, omissions and the deadline, and leaves every fact alone", () => {
    const applied = withSchedule({ ...before(), deadline: 1095 }, schedule);
    const later: Plan = {
      ...applied,
      now: 1030,
      revision: 9,
      tasks: applied.tasks.map((entry) => {
        if (entry.id === "t1") return { ...entry, status: "finished" };
        if (entry.id === "t2") return { ...entry, status: "running", durationMinutes: 25 };
        return entry.id === "t3" ? { ...entry, title: "Renamed" } : entry;
      }),
    };
    const added = task("t6", { assignment: at(1070) });
    const restored = restoreChoices({ ...later, tasks: [...later.tasks, added] }, before());
    assert.deepEqual([restored.now, restored.deadline, restored.revision], [1030, 1090, 9]);
    assert.deepEqual(restored.tasks, [
      later.tasks[0],
      later.tasks[1],
      { ...must(before().tasks[2]), title: "Renamed" },
      before().tasks[3],
      before().tasks[4],
      added,
    ]);
  });

  it("does not bring back a start that the organizer has since taken back", () => {
    const started = plan({ tasks: [task("t1", { status: "running", assignment: at(995) })] });
    const corrected = plan({ tasks: [task("t1", { assignment: at(1020) })] });
    assert.deepEqual(restoreChoices(corrected, started), corrected);
  });
});

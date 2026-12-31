import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type DelayReport, reportDelay } from "../../src/domain/delay.ts";
import { MAX_NOW, type Plan } from "../../src/domain/plan.ts";
import { hasStarted } from "../../src/domain/schedule.ts";
import { validatePlan } from "../../src/domain/validate.ts";
import { must } from "../oracle.ts";
import { randomPlan, STRATA } from "../random-plans.ts";
import { plan, seededRandom, task } from "../support.ts";

const at = (start: number, bundleId = "b1") => ({ start, bundleId });
const report = (changes: Partial<DelayReport> = {}): DelayReport => ({
  now: 1000,
  late: [],
  releasedPinIds: [],
  ...changes,
});
const late = (minutes: number, taskId = "t2") => ({ late: [{ taskId, minutes }] });

/** t2 is running until 1010, t3 is pinned right behind it on the same resource. */
const session = (): Plan =>
  plan({
    tasks: [
      task("t1", { status: "finished", assignment: at(970) }),
      task("t2", { status: "running", assignment: at(990) }),
      task("t3", { status: "pinned", assignment: at(1010) }),
      task("t4", { assignment: at(1040) }),
    ],
  });

const codesOf = (candidate: Plan, changes: Partial<DelayReport>): string[] => {
  const outcome = reportDelay(candidate, report(changes));
  assert.ok(!outcome.ok && outcome.code === "invalid_report", JSON.stringify(outcome));
  return outcome.errors.map(({ code, taskId }) => (taskId === null ? code : `${code} ${taskId}`));
};

describe("reportDelay", () => {
  it("extends running work and moves the time, and nothing else", () => {
    const unpinned = { ...session(), tasks: session().tasks.filter(({ id }) => id !== "t3") };
    const outcome = reportDelay(unpinned, report({ now: 1005, ...late(15) }));
    const [t1, t2, t4] = unpinned.tasks;
    assert.deepEqual(outcome, {
      ok: true,
      plan: { ...unpinned, now: 1005, tasks: [t1, { ...t2, durationMinutes: 35 }, t4] },
    });
  });

  it("accepts that only time has passed", () => {
    const outcome = reportDelay(session(), report({ now: 1009 }));
    assert.deepEqual(outcome, { ok: true, plan: { ...session(), now: 1009 } });
  });

  it("names the pin that late work runs into, and releases it only when told to", () => {
    const blocked = reportDelay(session(), report(late(15)));
    assert.deepEqual(blocked, {
      ok: false,
      code: "pins_in_the_way",
      pins: [
        {
          pinnedTaskId: "t3",
          runningTaskId: "t2",
          resourceId: "r1",
          message: '"Task t3" is pinned to a time when "Task t2" still needs "R1".',
        },
      ],
    });
    const released = reportDelay(session(), report({ ...late(15), releasedPinIds: ["t3"] }));
    assert.ok(released.ok);
    assert.deepEqual(
      released.plan.tasks.map(({ status, assignment, durationMinutes }) => [
        status,
        assignment?.start,
        durationMinutes,
      ]),
      [
        ["finished", 970, 20],
        ["running", 990, 35],
        ["planned", 1010, 20],
        ["planned", 1040, 20],
      ],
    );
  });

  it("releases a pin whose start has passed", () => {
    const tasks = [task("t3", { status: "pinned", assignment: at(1010) })];
    const outcome = reportDelay(plan({ tasks }), report({ now: 1011, releasedPinIds: ["t3"] }));
    assert.ok(outcome.ok);
    assert.equal(outcome.plan.tasks[0]?.status, "planned");
  });

  it("refuses times that make no sense", () => {
    assert.deepEqual(codesOf(session(), {}), ["nothing_reported"]);
    assert.deepEqual(codesOf(session(), { now: 999, ...late(5) }), ["time_went_back"]);
    assert.deepEqual(codesOf(session(), { now: 1091 }), ["deadline_passed"]);
    for (const now of [1000.5, Number.NaN, MAX_NOW + 1])
      assert.deepEqual(codesOf(session(), { now }), ["invalid_time"]);
  });

  it("refuses tasks that cannot be late, and lists every problem", () => {
    for (const taskId of ["t1", "t3", "t4"]) {
      assert.deepEqual(codesOf(session(), late(5, taskId)), [`task_not_running ${taskId}`]);
    }
    assert.deepEqual(codesOf(session(), late(5, "t9")), ["unknown_task t9"]);
    for (const minutes of [0, -5, 1.5, 241, Number.NaN]) {
      assert.deepEqual(codesOf(session(), late(minutes)), ["invalid_minutes t2"]);
    }
    const twice = { late: [...late(5).late, ...late(6).late], releasedPinIds: ["t4", "t9"] };
    assert.deepEqual(codesOf(session(), twice), ["repeated_task t2", "task_not_pinned t4", "unknown_task t9"]);
    assert.deepEqual(codesOf(session(), late(221)), ["task_too_long t2"]);
  });

  it("does not let running work be over without being finished", () => {
    assert.deepEqual(codesOf(session(), { now: 1010 }), ["task_should_be_over t2"]);
    const outcome = reportDelay(session(), report({ now: 1020, ...late(5) }));
    assert.ok(!outcome.ok && outcome.code === "invalid_report");
    assert.match(outcome.errors[0]?.message ?? "", /at least 6 more minutes late\.$/);
  });

  it("refuses to work from an invalid plan", () => {
    assert.throws(() => reportDelay(plan({ id: "" }), report({ now: 1001 })), /valid plan/);
  });

  it("never touches a start or a finished task, and always leaves a valid plan, on random plans", () => {
    const random = seededRandom(31);
    const size = { maxTasks: 8, maxResources: 3, minHorizon: 30, maxHorizon: 90, maxDuration: 30 };
    const seen = { accepted: 0, released: 0, refused: 0 };
    for (let round = 0; round < 3000; round += 1) {
      const candidate = randomPlan(random, size, must(STRATA[round % STRATA.length]));
      const text = JSON.stringify(candidate);
      const running = candidate.tasks.filter(({ status }) => status === "running");
      const asked = report({
        now: candidate.now + random(8),
        late: running.filter(() => random(3) > 0).map(({ id }) => ({ taskId: id, minutes: 1 + random(30) })),
      });
      let outcome = reportDelay(candidate, asked);
      if (!outcome.ok && outcome.code === "pins_in_the_way") {
        const releasedPinIds = [...new Set(outcome.pins.map(({ pinnedTaskId }) => pinnedTaskId))];
        outcome = reportDelay(candidate, { ...asked, releasedPinIds });
        assert.ok(outcome.ok, `releasing the named pins must be enough: ${text}`);
        seen.released += 1;
      }
      if (!outcome.ok) {
        seen.refused += 1;
        continue;
      }
      seen.accepted += 1;
      const { tasks } = outcome.plan;
      assert.deepEqual(validatePlan(outcome.plan), [], text);
      for (const [index, before] of candidate.tasks.entries()) {
        const after = must(tasks[index]);
        assert.deepEqual(after.assignment, before.assignment, text);
        if (before.status === "finished") assert.deepEqual(after, before, text);
        assert.equal(hasStarted(after), hasStarted(before), text);
      }
    }
    assert.ok(Math.min(seen.accepted, seen.released, seen.refused) > 20, JSON.stringify(seen));
  });
});

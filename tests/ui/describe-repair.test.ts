import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compareDeadlines,
  type DeadlineComparison,
  previewRepairs,
  type RepairPreviews,
} from "../../src/application/repair-preview.ts";
import type { Plan } from "../../src/domain/plan.ts";
import {
  describeChanges,
  describeElapsed,
  describeGain,
  describeOmissions,
  describePreviews,
  describeSecond,
  describeStatus,
  describeValue,
  describeWork,
} from "../../src/ui/describe-repair.ts";
import { crowdedPlan } from "../crowded-plan.ts";
import { must } from "../oracle.ts";
import { createDirectSearch } from "../repair-fakes.ts";
import { plan, resource, task } from "../support.ts";

const at = (start: number) => ({ start, bundleId: "b1" });
const optional = (value: number) => ({ mandatory: false, value }) as const;

async function preview(candidate: Plan, steps = 5000): Promise<RepairPreviews> {
  const outcome = await previewRepairs(createDirectSearch(), candidate, steps);
  assert.ok(outcome.ok, JSON.stringify(outcome));
  return outcome;
}

async function compare(candidate: Plan, steps = 5000): Promise<DeadlineComparison> {
  const outcome = await compareDeadlines(createDirectSearch(), candidate, steps);
  assert.ok(outcome.ok, JSON.stringify(outcome));
  return outcome;
}

/** Maya can do one of the two optional tasks beside the required one. */
const tight = (): Plan =>
  plan({
    deadline: 1055,
    resources: [resource("r1", { name: "Maya" })],
    tasks: [
      task("t1", { title: "Fix login", assignment: at(1000) }),
      task("t2", { ...optional(8), title: "Stickers", assignment: at(1020) }),
      task("t3", { ...optional(5), title: "Badges", assignment: at(1030), status: "pinned" }),
    ],
  });

/** The same without the pin, so that five more minutes make room for both. */
const loose = (): Plan => ({ ...tight(), tasks: tight().tasks.map((entry) => ({ ...entry, status: "planned" })) });

/** Work that has to be kept and needs more minutes than there are, even with five more. */
const hopeless = (): Plan => plan({ deadline: 1030, tasks: [task("t1"), task("t2")] });

describe("describeStatus", () => {
  it("never reads an exhausted budget as a proof, in either direction", () => {
    assert.equal(describeStatus("OPTIMAL", plan()), "Proven best");
    assert.equal(describeStatus("INFEASIBLE", plan()), "Proven impossible");
    assert.equal(describeStatus("FEASIBLE", plan()), "Best found so far, not proven");
    assert.equal(describeStatus("UNKNOWN", plan()), "Ran out of search budget before finding any plan");
    for (const status of ["FEASIBLE", "UNKNOWN"] as const) {
      assert.doesNotMatch(describeStatus(status, plan()), /impossible|infeasible|no legal plan|^proven/i);
    }
  });

  it("limits a proof under a condition to plans that meet it", () => {
    const keeps = { kind: "keeps", taskId: "t1" } as const;
    const holds = { kind: "holds", taskId: "t2" } as const;
    assert.equal(describeStatus("OPTIMAL", plan(), keeps), 'Proven best that keeps "Task t1"');
    assert.equal(describeStatus("OPTIMAL", plan(), holds), 'Proven best that leaves "Task t2" where it was');
    assert.equal(describeStatus("FEASIBLE", plan(), keeps), "Best found so far, not proven");
  });
});

describe("the words of a proposal", () => {
  it("give the exact old and new place of every kept task that changes", async () => {
    const late = plan({
      resources: [resource("r1", { name: "Maya" })],
      tasks: [
        task("t1", { title: "Fix login", status: "running", assignment: at(990) }),
        task("t2", { title: "Demo", predecessorIds: ["t1"], assignment: at(1005) }),
        task("t3", { title: "Pitch" }),
      ],
    });
    const { proposals } = await preview(late);
    assert.deepEqual(describeChanges(must(proposals[0])), [
      {
        taskId: "t2",
        title: "Demo",
        before: "16:45 to 17:05 on Maya",
        after: "16:50 to 17:10 on Maya",
        reason: '"Demo" starts 5 minutes later because it waits for "Fix login".',
      },
      { taskId: "t3", title: "Pitch", before: "no time yet", after: "17:10 to 17:30 on Maya", reason: null },
    ]);
    assert.equal(describeValue(must(proposals[0])), "no task is optional");
  });

  it("name what is left out, what it is worth and what it loses", async () => {
    const { proposals } = await preview(tight());
    const best = must(proposals[0]);
    assert.equal(describeValue(best), "8 of 13");
    assert.deepEqual(describeOmissions(best), [
      {
        taskId: "t3",
        title: "Badges",
        worth: 5,
        loses: "Loses its time, 17:10 to 17:30 on Maya, and its pin.",
        reason: '"Badges" does not fit beside the work that is kept.',
      },
    ]);
    const nowhere = plan({
      ...tight(),
      tasks: tight().tasks.map((entry) => ({ ...entry, assignment: null, status: "planned" })),
    });
    assert.deepEqual(
      describeOmissions(must((await preview(nowhere)).proposals[0])).map(({ loses }) => loses),
      [null],
    );
  });
});

describe("the words around the proposals", () => {
  it("say why there is no second repair, and claim a proof only where there is one", () => {
    const base = { proposals: [{}] } as unknown as RepairPreviews;
    const words = (second: RepairPreviews["second"]) => describeSecond({ ...base, second });
    assert.equal(words("found"), null);
    assert.match(words("none_exists") ?? "", /That is proven\.$/);
    assert.match(words("none_found") ?? "", /not proven, so one may exist\.$/);
    assert.match(words("nothing_to_trade") ?? "", /changes nothing/);
    assert.equal(describeSecond({ ...base, proposals: [], second: "none_exists" }), null);
  });

  it("announce how many repairs there are and what each claims", async () => {
    const two = describePreviews(await preview(tight()));
    assert.match(two, /^Two repairs found\. Repair 1: Proven best\. Repair 2: Proven best that keeps "Badges"\. /);
    assert.match(two, /Nothing is saved until you apply one\.$/);
    assert.equal(describePreviews(await preview(hopeless())), "There is no repair to show. Proven impossible.");
  });

  it("describe a search, a cancel and a failure without suggesting anything", () => {
    const about = plan();
    const stopped = (outcome: Parameters<typeof describeWork>[0] & { kind: "stopped" }) => describeWork(outcome);
    assert.equal(describeWork(null), "");
    const repairs = { kind: "repairs", previous: null } as const;
    const deadlines = { kind: "deadlines", previous: null } as const;
    const searching = { kind: "searching", about, maxExpansions: 1 } as const;
    assert.equal(describeWork({ ...searching, question: repairs }), "Looking for a repair, for up to 1 step…");
    assert.match(describeWork({ ...searching, question: deadlines }), /^Comparing the two deadlines, .* each…$/);
    assert.equal(
      stopped({ kind: "stopped", about, outcome: { ok: false, code: "cancelled" } }),
      "The search was cancelled. There is no suggestion.",
    );
    assert.match(
      stopped({ kind: "stopped", about, outcome: { ok: false, code: "worker_failed", message: "No workers here." } }),
      /^Repairs are not available.* The saved plan is unchanged\. No workers here\.$/,
    );
    const violation = { code: "double_booked", taskId: "t1", otherTaskId: "t2", message: "Both at once." } as const;
    assert.match(
      stopped({
        kind: "stopped",
        about,
        outcome: { ok: false, code: "defective_suggestion", violations: [violation] },
      }),
      /so it is not shown\. The saved plan is unchanged\. Both at once\.$/,
    );
    const errors = [{ code: "horizon_too_long", path: "", taskId: null, message: "Too long." }] as unknown as [];
    assert.equal(
      stopped({ kind: "stopped", about, outcome: { ok: false, code: "deadline_too_far", errors } }),
      "Five more minutes cannot be compared. Too long.",
    );
  });
});

describe("describeGain", () => {
  it("counts the value, the tasks and the moves that five minutes buy", async () => {
    const comparison = await compare(loose());
    assert.equal(comparison.isProvisional, false);
    assert.equal(
      describeWork({ kind: "deadlines", about: loose(), comparison, shown: null }).includes("provisional"),
      false,
    );
    assert.deepEqual(describeGain(comparison), [
      "5 more optional value: 13 instead of 8.",
      'Keeps "Badges", which the earlier deadline leaves out.',
      "Costs 1 move: 1 instead of 0.",
      "Moves tasks by 10 minutes more in total: 10 instead of 0.",
    ]);
    // The same difference, read the other way round, is what an unfinished search could show.
    assert.deepEqual(describeGain({ ...comparison, current: comparison.extended, extended: comparison.current }), [
      "5 less optional value: 8 instead of 13.",
      'Leaves out "Badges", which the earlier deadline keeps.',
      "Avoids 1 move: 0 instead of 1.",
      "Moves tasks by 10 minutes less in total: 0 instead of 10.",
    ]);
  });

  it("says when the minutes buy nothing", async () => {
    const relaxed = plan({ tasks: [task("t1", { assignment: at(1000) })] });
    assert.deepEqual(describeGain(await compare(relaxed)), [
      "Nothing: both deadlines keep the same tasks with the same number of moves.",
    ]);
  });

  it("calls something impossible only when that is proven", async () => {
    assert.deepEqual(describeGain(await compare(hopeless())), [
      "Five more minutes do not help: no legal plan exists with either deadline.",
    ]);
    const saved = plan({ deadline: 1035, tasks: [task("t1"), task("t2")] });
    const rescued = await compare(saved);
    assert.deepEqual(describeGain(rescued), [
      "A plan that works: none exists without the five minutes, and with them there is one.",
    ]);

    const unknown = { status: "UNKNOWN", schedule: null, objective: null } as const;
    const current = { ...rescued.current, repair: { ...rescued.current.repair, ...unknown } };
    const extended = { ...rescued.extended, proposal: null, repair: { ...rescued.extended.repair, ...unknown } };
    const unproven = [
      describeGain({ ...rescued, current }),
      describeGain({ ...rescued, current, extended }),
      describeGain({ ...rescued, extended }),
      describeGain({ ...rescued, current: rescued.extended, extended }),
    ].flat();
    assert.equal(unproven.length, 4);
    for (const words of unproven) assert.match(words, /so far/);
    for (const words of unproven) assert.doesNotMatch(words, /exists? (?:with|without)|impossible/);
  });

  it("is marked as provisional in the live region while a side is unproven", async () => {
    const comparison = await compare(crowdedPlan(), 50);
    assert.equal(comparison.isProvisional, true);
    const words = describeWork({ kind: "deadlines", about: crowdedPlan(), comparison, shown: null });
    assert.match(words, /The comparison is provisional\./);
  });
});

describe("describeElapsed", () => {
  it("rounds for people and keeps the unit", () => {
    assert.deepEqual([0.2, 1, 41.6, 999.4, 999.6, 12_340].map(describeElapsed), [
      "less than 1 ms",
      "1 ms",
      "42 ms",
      "999 ms",
      "1.0 s",
      "12.3 s",
    ]);
  });
});

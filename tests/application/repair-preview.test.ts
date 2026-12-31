import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canSearchLonger,
  compareDeadlines,
  continueComparison,
  continuePreview,
  previewRepairs,
  type RepairPreviews,
  type RepairProposal,
} from "../../src/application/repair-preview.ts";
import { findRepair, type RepairSearch, type SearchOutcome } from "../../src/application/repair-search.ts";
import { checkSchedule } from "../../src/domain/check-schedule.ts";
import { compareRankings, measureSchedule } from "../../src/domain/objective.ts";
import type { Plan } from "../../src/domain/plan.ts";
import { conditionsAgainst, scheduleOf, underCondition } from "../../src/domain/proposal.ts";
import { type RepairStatus, repairPlan } from "../../src/domain/search.ts";
import { busyPlan, crowdedPlan } from "../crowded-plan.ts";
import { enumerateBest, must } from "../oracle.ts";
import { randomPlan, STRATA, TINY } from "../random-plans.ts";
import { createDirectSearch, createScriptedSearch, FAKE_ELAPSED_MS, sabotage } from "../repair-fakes.ts";
import { plan, resource, seededRandom, task } from "../support.ts";

const at = (start: number, bundleId = "b1") => ({ start, bundleId });
const optional = (value: number) => ({ mandatory: false, value }) as const;

const preview = async (candidate: Plan, budget?: number): Promise<RepairPreviews> => {
  const outcome = await previewRepairs(createDirectSearch(), candidate, budget);
  assert.ok(outcome.ok, JSON.stringify(outcome));
  return outcome;
};
const startOf = ({ schedule }: RepairProposal, id: string) =>
  must(schedule.find(({ taskId }) => taskId === id)).assignment?.start ?? null;

describe("findRepair", () => {
  it("passes on a legal suggestion with the time it took", async () => {
    const outcome = await findRepair(createDirectSearch(), busyPlan(), 50_000);
    assert.ok(outcome.ok);
    assert.equal(outcome.repair.status, "OPTIMAL");
    assert.equal(outcome.elapsedMs, FAKE_ELAPSED_MS);
  });

  it("withholds a schedule that breaks the plan, and says how", async () => {
    const real = createDirectSearch();
    const broken: RepairSearch = {
      ...real,
      search: async (candidate, budget) =>
        sabotage(await real.search(candidate, budget), (repair) =>
          repair.schedule === null
            ? repair
            : { ...repair, schedule: repair.schedule.map(({ taskId }) => ({ taskId, assignment: at(1000) })) },
        ),
    };
    for (const outcome of [await findRepair(broken, plan(), 100), await previewRepairs(broken, plan(), 100)]) {
      assert.ok(!outcome.ok && outcome.code === "defective_suggestion");
      assert.deepEqual(
        outcome.violations.map(({ code }) => code),
        ["double_booked"],
      );
      assert.ok(!("repair" in outcome));
    }
  });

  it("withholds a legal schedule whose objective is not its own", async () => {
    const real = createDirectSearch();
    const outcome = await findRepair(
      {
        ...real,
        search: async (candidate, budget) =>
          sabotage(await real.search(candidate, budget), (repair) =>
            repair.objective === null ? repair : { ...repair, objective: { ...repair.objective, keptValue: 99 } },
          ),
      },
      plan(),
      100,
    );
    assert.deepEqual(outcome, { ok: false, code: "defective_suggestion", violations: [] });
  });
});

describe("previewRepairs", () => {
  const twoOrOne = plan({
    tasks: [
      task("t1", { ...optional(10), durationMinutes: 60 }),
      task("t2", { ...optional(8), durationMinutes: 45 }),
      task("t3", { ...optional(8), durationMinutes: 45 }),
    ],
  });

  it("offers the best repair, and next the best that keeps what the first leaves out", async () => {
    const { proposals, second, repair, elapsedMs } = await preview(twoOrOne);
    assert.deepEqual([repair.status, second, proposals.length], ["OPTIMAL", "found", 2]);
    const [first, other] = [must(proposals[0]), must(proposals[1])];
    assert.deepEqual([first.condition, first.objective.keptValue], [null, 16]);
    assert.deepEqual(first.objective.omittedTaskIds, ["t1"]);
    assert.deepEqual(other.condition, { kind: "keeps", taskId: "t1" });
    // The value is counted against the real plan, although the search saw t1 as mandatory.
    assert.deepEqual([other.objective.keptValue, other.status], [10, "OPTIMAL"]);
    assert.equal(other.summary, 'This is the best legal plan that keeps "Task t1".');
    assert.deepEqual([first.newDeadline, other.newDeadline], [null, null]);
    assert.equal(elapsedMs, 2 * FAKE_ELAPSED_MS);
  });

  it("offers to leave a moved task where it was when nothing is left out", async () => {
    // t1 runs until 1020. Moving t2 behind t3 is one change; holding t2 is impossible, so t3 cannot be traded.
    const candidate = plan({
      resources: [resource("r1", { blocked: [{ start: 1000, end: 1010 }] })],
      tasks: [task("t1", { assignment: at(1000) }), task("t2", { assignment: at(1020) })],
    });
    const single = await preview(candidate);
    assert.deepEqual([single.second, single.proposals.length], ["none_exists", 1]);

    // Both want 1010. The first repair moves one of them, the second moves the other.
    const both = plan({ tasks: [task("t1", { assignment: at(1010) }), task("t2", { assignment: at(1010) })] });
    const { proposals } = await preview(both);
    const [first, other] = [must(proposals[0]), must(proposals[1])];
    const [moved] = first.changes;
    assert.equal(first.changes.length, 1);
    assert.deepEqual(other.condition, { kind: "holds", taskId: moved?.taskId });
    assert.equal(startOf(other, must(moved).taskId), 1010);
    assert.match(other.summary, /leaves "Task t\d" where it was\.$/);
  });

  it("has nothing to trade when the plan can stay as it is", async () => {
    const { proposals, second } = await preview(plan({ tasks: [task("t1", { assignment: at(1010) })] }));
    assert.deepEqual([second, proposals.length, proposals[0]?.changes], ["nothing_to_trade", 1, []]);
  });

  it("shows no proposal for a proof that none exists, and keeps the reason", async () => {
    const { proposals, second, repair } = await preview(plan({ deadline: 1030 }));
    assert.deepEqual([proposals, second, repair.status], [[], "none_exists", "INFEASIBLE"]);
    assert.match(repair.explanation.summary, /^No legal plan exists/);
  });

  it("does not call a second repair impossible while an optional pin could make room for it", async () => {
    // t2 cannot be held beside the pinned t1 unless t1 goes, and holding both is what validation refuses.
    const candidate = plan({
      tasks: [
        task("t1", { ...optional(5), status: "pinned", assignment: at(1010) }),
        task("t2", { assignment: at(1015) }),
      ],
    });
    assert.equal((await preview(candidate)).second, "none_found");
  });

  it("does not call a second repair impossible because the budget for it ran out", async () => {
    const search = createScriptedSearch((candidate, call) => {
      const { paused: _, ...found } = repairPlan(candidate);
      if (call === 1) return { ok: true, repair: { ...found, continuation: null }, elapsedMs: 1 };
      const continuation = { requestId: "2", plan: candidate, nodesVisited: 1 };
      return {
        ok: true,
        repair: { ...found, status: "UNKNOWN", schedule: null, objective: null, continuation },
        elapsedMs: 1,
      };
    });
    const outcome = await previewRepairs(search, twoOrOne, 10);
    assert.ok(outcome.ok);
    assert.deepEqual([outcome.second, outcome.proposals.length], ["none_found", 1]);
  });

  it("puts a better second repair first when the search without conditions was not finished", async () => {
    const poor = scheduleOf(plan({ tasks: twoOrOne.tasks.map((entry) => ({ ...entry, assignment: null })) }));
    const search = createScriptedSearch((candidate, call) => {
      const repair = repairPlan(candidate);
      const { paused: _, ...found } = repair;
      const answer: SearchOutcome = { ok: true, repair: { ...found, continuation: null }, elapsedMs: 1 };
      if (call > 1) return answer;
      return sabotage(answer, (whole) => ({
        nodesVisited: 1,
        explanation: whole.explanation,
        continuation: { requestId: "1", plan: candidate, nodesVisited: 1 },
        status: "FEASIBLE",
        schedule: poor,
        objective: measureSchedule(candidate, poor),
      }));
    });
    const outcome = await previewRepairs(search, twoOrOne, 10);
    assert.ok(outcome.ok);
    const [first, other] = outcome.proposals;
    assert.deepEqual([first?.condition?.kind, first?.objective.keptValue], ["keeps", 10]);
    assert.deepEqual([other?.condition, other?.status, other?.objective.keptValue], [null, "FEASIBLE", 0]);
  });

  it("goes on where it paused, with one more budget for each side, until everything is proven", async () => {
    const whole = await preview(busyPlan());
    assert.equal(whole.repair.status, "OPTIMAL");
    const search = createDirectSearch();
    let outcome = await previewRepairs(search, busyPlan(), 500);
    let rounds = 1;
    while (outcome.ok && outcome.repair.continuation !== null) {
      assert.equal(outcome.repair.status, "FEASIBLE");
      for (const proposal of outcome.proposals)
        if (proposal.condition === null) assert.equal(proposal.status, "FEASIBLE");
      outcome = await continuePreview(search, outcome, 500);
      rounds += 1;
      assert.ok(outcome.ok && outcome.budget === 500 * rounds);
    }
    assert.ok(outcome.ok && rounds > 2);
    assert.deepEqual(outcome.repair, whole.repair);
    assert.deepEqual(outcome.proposals[0], whole.proposals[0]);
    assert.equal(search.calls.filter((call) => call === "resume 500").length, rounds - 1);

    // Once the best repair is proven, only the second is searched again.
    const calls = search.calls.length;
    await continuePreview(search, outcome, 500);
    assert.ok(search.calls.slice(calls).every((call) => call.startsWith("search ")));
  });

  it("can search longer exactly while something is not proven", async () => {
    const proven = await preview(busyPlan());
    assert.equal(canSearchLonger(proven), false);
    assert.equal(canSearchLonger(await preview(busyPlan(), 500)), true);
    assert.equal(canSearchLonger({ ...proven, second: "none_found" }), true);
    const unproven = proven.proposals.map((proposal): RepairProposal => ({ ...proposal, status: "FEASIBLE" }));
    assert.equal(canSearchLonger({ ...proven, proposals: unproven }), true);
  });

  it("never calls an unfinished second repair the best one", async () => {
    const { proposals } = await preview(crowdedPlan(), 300);
    const other = must(proposals.find(({ condition }) => condition !== null));
    assert.equal(other.status, "FEASIBLE");
    assert.match(other.summary, /a better one may exist\.$/);
  });

  it("spends at most one more budget on all attempts at a second repair", async () => {
    let nodes = 0;
    const real = createDirectSearch();
    const counting: RepairSearch = {
      ...real,
      async search(candidate, budget) {
        const outcome = await real.search(candidate, budget);
        if (outcome.ok) nodes += outcome.repair.nodesVisited;
        return outcome;
      },
    };
    await previewRepairs(counting, crowdedPlan(), 200);
    assert.ok(nodes > 200 && nodes <= 400, `${nodes}`);
  });

  it("gives nothing at all when the search is cancelled or fails, however far it was", async () => {
    const real = createDirectSearch();
    for (const failure of [
      { ok: false, code: "cancelled" },
      { ok: false, code: "worker_failed", message: "It broke." },
    ] as const) {
      for (const failingCall of [1, 2]) {
        let calls = 0;
        const search: RepairSearch = {
          ...real,
          search: async (candidate, budget) => {
            calls += 1;
            return calls === failingCall ? failure : real.search(candidate, budget);
          },
        };
        assert.deepEqual(await previewRepairs(search, twoOrOne, 1000), failure);
        calls = 0;
        assert.deepEqual(await compareDeadlines(search, twoOrOne, 1000), failure);
      }
    }
  });

  it("offers two legal, different and best repairs on tiny plans, and misses none", async (t) => {
    const random = seededRandom(4242);
    const seen = { found: 0, none_exists: 0, none_found: 0, nothing_to_trade: 0 };
    for (let round = 0; round < 500; round += 1) {
      const candidate = randomPlan(random, TINY, must(STRATA[round % STRATA.length]));
      const text = JSON.stringify(candidate);
      const { proposals, second } = await preview(candidate);
      seen[second] += 1;
      assert.equal(proposals.length === 2, second === "found", text);
      const best = enumerateBest(candidate);
      assert.deepEqual(proposals[0]?.schedule ?? null, best?.schedule ?? null, text);
      for (const proposal of proposals) {
        assert.deepEqual(checkSchedule(candidate, proposal.schedule).violations, [], text);
        assert.deepEqual(measureSchedule(candidate, proposal.schedule), proposal.objective, text);
      }
      const [first, other] = proposals;
      if (first === undefined) continue;
      // Every condition before the one that was met, or all of them if none was, must really be impossible.
      const conditions = conditionsAgainst(candidate, first.objective);
      const met = conditions.findIndex(({ taskId }) => taskId === other?.condition?.taskId);
      if (second !== "none_found") {
        for (const condition of met === -1 ? conditions : conditions.slice(0, met)) {
          if (second === "found" && candidate.tasks.some(({ status }) => status === "pinned")) break;
          assert.equal(enumerateBest(underCondition(candidate, condition)), null, text);
        }
      }
      if (other === undefined) continue;
      assert.ok(compareRankings(first.objective, other.objective) < 0, text);
      const { kind, taskId } = must(other.condition);
      if (kind === "keeps") {
        assert.deepEqual([startOf(first, taskId), startOf(other, taskId) !== null], [null, true], text);
      } else {
        const old = must(candidate.tasks.find(({ id }) => id === taskId)).assignment;
        const placeIn = ({ schedule }: RepairProposal) => must(schedule.find((entry) => entry.taskId === taskId));
        assert.notDeepEqual(placeIn(first).assignment, old, text);
        assert.deepEqual(placeIn(other).assignment, old, text);
      }
    }
    t.diagnostic(JSON.stringify(seen));
    assert.ok(Math.min(seen.found, seen.none_exists, seen.nothing_to_trade) > 20, JSON.stringify(seen));
  });
});

describe("compareDeadlines", () => {
  it("shows what five more minutes would keep, on the same facts", async () => {
    const candidate = plan({
      tasks: [
        task("t1", { status: "running", assignment: at(990), durationMinutes: 60 }),
        task("t2", { ...optional(4), durationMinutes: 45 }),
      ],
    });
    const outcome = await compareDeadlines(createDirectSearch(), candidate);
    assert.ok(outcome.ok);
    const { current, extended, isProvisional } = outcome;
    assert.deepEqual([current.proposal?.objective.keptValue, extended.proposal?.objective.keptValue], [0, 4]);
    assert.deepEqual([current.proposal?.newDeadline, extended.proposal?.newDeadline], [null, 1095]);
    assert.deepEqual(extended.plan, { ...candidate, deadline: 1095 });
    assert.deepEqual([isProvisional, outcome.elapsedMs], [false, 2 * FAKE_ELAPSED_MS]);
    assert.equal(candidate.deadline, 1090);
  });

  it("is provisional unless both sides are proven, for every pair of statuses", async () => {
    const candidate = plan({ tasks: [task("t1", { assignment: at(1010) })] });
    const statuses: readonly RepairStatus[] = ["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN"];
    const answer = (asked: Plan, status: RepairStatus): SearchOutcome => {
      const { paused: _, ...found } = repairPlan(asked);
      assert.ok(found.schedule !== null);
      const continuation = { requestId: "1", plan: asked, nodesVisited: 1 };
      const repair =
        status === "OPTIMAL" || status === "FEASIBLE"
          ? { ...found, status, continuation: status === "FEASIBLE" ? continuation : null }
          : {
              ...found,
              status,
              schedule: null,
              objective: null,
              continuation: status === "UNKNOWN" ? continuation : null,
            };
      return { ok: true, repair, elapsedMs: 1 };
    };
    for (const now of statuses) {
      for (const later of statuses) {
        const search = createScriptedSearch((asked) => answer(asked, asked.deadline === 1090 ? now : later));
        const outcome = await compareDeadlines(search, candidate, 10);
        assert.ok(outcome.ok);
        const proven = ["OPTIMAL", "INFEASIBLE"];
        assert.equal(outcome.isProvisional, !(proven.includes(now) && proven.includes(later)), `${now} and ${later}`);
        assert.deepEqual([outcome.current.repair.status, outcome.extended.repair.status], [now, later]);
        assert.equal(outcome.current.proposal === null, now === "INFEASIBLE" || now === "UNKNOWN");
      }
    }
  });

  it("gives both sides the same extra budget until both are proven", async () => {
    const search = createDirectSearch();
    const whole = await compareDeadlines(createDirectSearch(), busyPlan());
    assert.ok(whole.ok && !whole.isProvisional);
    let outcome = await compareDeadlines(search, busyPlan(), 700);
    assert.ok(outcome.ok && outcome.isProvisional);
    for (let round = 0; outcome.ok && outcome.isProvisional; round += 1) {
      assert.ok(round < 100);
      outcome = await continueComparison(search, outcome, 700);
    }
    assert.ok(outcome.ok);
    assert.deepEqual([outcome.current, outcome.extended], [whole.current, whole.extended]);
    assert.ok(search.calls.every((call) => call.endsWith(" 700")));
  });

  it("refuses when five more minutes would leave the horizon", async () => {
    const outcome = await compareDeadlines(createDirectSearch(), plan({ deadline: 1236 }));
    assert.ok(!outcome.ok && outcome.code === "deadline_too_far");
    assert.deepEqual(
      outcome.errors.map(({ code }) => code),
      ["horizon_too_long"],
    );
  });

  it("passes on a failure while it goes on", async () => {
    const paused = await compareDeadlines(createDirectSearch(), busyPlan(), 10);
    assert.ok(paused.ok);
    const failing = createScriptedSearch(() => ({ ok: false, code: "cancelled" }));
    assert.deepEqual(await continueComparison(failing, paused, 10), { ok: false, code: "cancelled" });
  });
});

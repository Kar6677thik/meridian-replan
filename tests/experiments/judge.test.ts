import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Answer, inspect, type Tiers } from "../../experiments/answers.ts";
import { compareTiers, gapTo, judge } from "../../experiments/judge.ts";
import { plan, task } from "../support.ts";

/** A legal answer that reports its objective truthfully. */
function answer(changes: Partial<Answer>): Answer {
  const tiers: Tiers = [16, 1, 10, 1080];
  return {
    case: "c0001",
    solver: "search",
    claim: "OPTIMAL",
    provenTiers: 4,
    tiers,
    places: { a: [1000, "b1"] },
    effort: {},
    violations: [],
    measured: changes.tiers === undefined ? tiers : changes.tiers,
    ...changes,
  };
}

const infeasible = { claim: "INFEASIBLE", tiers: null, places: null } as const;
const found = { claim: "FEASIBLE", provenTiers: 0 } as const;

describe("judge", () => {
  it("has nothing to say about two equal proofs", () => {
    const verdict = judge([answer({}), answer({ solver: "cp_sat", places: { a: [1001, "b1"] } })]);
    assert.deepEqual(verdict, {
      invalid: [],
      misreported: [],
      contradictions: [],
      disagreements: [],
      certified: [16, 1, 10, 1080],
    });
  });

  it("catches a proof that a better schedule refutes, in every tier", () => {
    for (const better of [
      [17, 9, 99, 1090],
      [16, 0, 99, 1090],
      [16, 1, 9, 1090],
      [16, 1, 10, 1079],
    ] satisfies Tiers[]) {
      const verdict = judge([answer({}), answer({ solver: "right_shift", ...found, tiers: better })]);
      assert.deepEqual(verdict.contradictions, [{ prover: "search", refutedBy: "right_shift" }]);
    }
  });

  it("catches a proof of infeasibility beside a legal schedule, and two proofs that differ", () => {
    const verdict = judge([answer(infeasible), answer({ solver: "cp_sat" })]);
    assert.deepEqual(verdict.contradictions, [{ prover: "search", refutedBy: "cp_sat" }]);
    assert.deepEqual(verdict.disagreements, [["search", "cp_sat"]]);
  });

  it("holds an unfinished CP-SAT proof only to the tiers it has proven", () => {
    const partial = answer({ solver: "cp_sat", claim: "FEASIBLE", provenTiers: 1 });
    const fewerChanges = answer({ ...found, tiers: [16, 0, 0, 1080] });
    assert.deepEqual(judge([partial, fewerChanges]).contradictions, []);
    const moreValue = answer({ ...found, tiers: [17, 0, 0, 1080] });
    assert.deepEqual(judge([partial, moreValue]).contradictions, [{ prover: "cp_sat", refutedBy: "search" }]);
    assert.equal(judge([partial, moreValue]).certified, null);
  });

  it("does not accept a schedule that breaks a rule as evidence, and names who sent it", () => {
    const broken = answer({ solver: "cp_sat", tiers: [99, 0, 0, 1000], violations: ["double_booked:a"] });
    const verdict = judge([answer({}), broken]);
    assert.deepEqual([verdict.invalid, verdict.contradictions], [["cp_sat"], []]);
  });

  it("names a solver whose objective is not the one its schedule has", () => {
    assert.deepEqual(judge([answer({ measured: [16, 1, 11, 1080] })]).misreported, ["search"]);
  });

  it("knows that no best schedule exists", () => {
    assert.equal(judge([answer(infeasible), answer({ solver: "cp_sat", ...infeasible })]).certified, "none");
  });
});

describe("tiers", () => {
  it("compares the first difference, with only the kept value counting up", () => {
    assert.ok(compareTiers([5, 9, 9, 9], [4, 0, 0, 0]) < 0);
    assert.ok(compareTiers([5, 1, 0, 0], [5, 0, 9, 9]) > 0);
    assert.equal(compareTiers([5, 1, 0, 0], [5, 0, 9, 9], 1), 0);
  });

  it("measures a gap in the first tier that differs", () => {
    assert.deepEqual(gapTo([16, 1, 10, 1080], [10, 0, 0, 1050]), { tier: 0, amount: 6 });
    assert.deepEqual(gapTo([16, 1, 10, 1080], [16, 1, 14, 1070]), { tier: 2, amount: 4 });
    assert.equal(gapTo([16, 1, 10, 1080], [16, 1, 10, 1080]), null);
  });
});

describe("inspect", () => {
  const candidate = plan({ tasks: [task("a"), task("b", { mandatory: false, value: 3 })] });
  const claimed = { claim: "FEASIBLE", provenTiers: 0, effort: {}, tiers: [0, 0, 0, 1020] } as const;

  it("records every broken rule, a task that is not in the plan included", () => {
    const { violations } = inspect("c1", candidate, "cp_sat", {
      ...claimed,
      places: { b: [999, "b1"], ghost: [1000, "b1"] },
    });
    assert.deepEqual(violations.toSorted(), ["required_task_omitted:a", "starts_before_now:b", "unknown_task:ghost"]);
  });

  it("measures the schedule itself and keeps what the solver said", () => {
    const { tiers, measured, violations } = inspect("c1", candidate, "cp_sat", {
      ...claimed,
      places: { a: [1000, "b1"], b: [1020, "b1"] },
    });
    assert.deepEqual([tiers, measured, violations], [[0, 0, 0, 1020], [3, 0, 0, 1040], []]);
  });
});

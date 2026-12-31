import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countBy, percent, quantile } from "../../analysis/stats.ts";
import { CASE_STRATA, caseSpecs, caseStrataOf, drawCase } from "../../experiments/cases.ts";
import { MAX_HORIZON_MINUTES } from "../../src/domain/plan.ts";
import { validatePlan } from "../../src/domain/validate.ts";
import { plan, task } from "../support.ts";

const TASKS_PER_SIZE = { tiny: [2, 4], medium: [5, 8], full: [9, 12] } as const;

describe("the cases of the experiment", () => {
  const cases = caseSpecs(8_000_000, 160).map((spec) => drawCase(spec));

  it("are valid plans of their size that show the difficulty of their stratum", () => {
    for (const { plan: candidate, size, stratum, seed } of cases) {
      const [min, max] = TASKS_PER_SIZE[size];
      assert.deepEqual(validatePlan(candidate), [], `seed ${seed}`);
      assert.ok(candidate.tasks.length >= min && candidate.tasks.length <= max, `seed ${seed}`);
      assert.ok(candidate.deadline - candidate.now <= MAX_HORIZON_MINUTES, `seed ${seed}`);
      assert.ok(caseStrataOf(candidate).includes(stratum), `seed ${seed}`);
    }
  });

  it("split evenly over the strata, and each size has drawn and delayed plans", () => {
    const strata = countBy(cases, ({ stratum }) => stratum);
    assert.deepEqual(
      [...strata],
      CASE_STRATA.map((stratum) => [stratum, cases.length / CASE_STRATA.length]),
    );
    const kinds = countBy(cases, ({ size, kind }) => `${size} ${kind}`);
    assert.deepEqual(Object.fromEntries(kinds), {
      "tiny drawn": 16,
      "tiny delayed": 16,
      "medium drawn": 24,
      "medium delayed": 24,
      "full drawn": 40,
      "full delayed": 40,
    });
  });

  it("depend on their own seed only", () => {
    for (const spec of caseSpecs(8_000_000, 3)) {
      const again = drawCase(spec);
      assert.deepEqual(
        again,
        cases.find(({ id }) => id === spec.id),
      );
      assert.notDeepEqual(drawCase({ ...spec, seed: 1 }).plan, again.plan);
    }
  });
});

describe("caseStrataOf", () => {
  it("measures the plan and not the wish", () => {
    // 90 minutes are left. One resource is asked for 40 of them, and nothing has a place.
    assert.deepEqual(caseStrataOf(plan()), []);
    const full = plan({
      tasks: [
        task("a", { durationMinutes: 72, mandatory: false, value: 1 }),
        task("b", {
          status: "pinned",
          assignment: { start: 1066, bundleId: "b1" },
          ...{ bundles: [{ id: "b1", resourceIds: ["r2"] }] },
        }),
      ],
    });
    assert.deepEqual(caseStrataOf(full), CASE_STRATA);
  });
});

describe("the statistics of the report", () => {
  it("takes a quantile from the measured values, whatever their order", () => {
    const values = [5, 1, 4, 2, 3];
    assert.deepEqual(
      [0, 0.5, 0.95, 1].map((share) => quantile(values, share)),
      [1, 3, 5, 5],
    );
    assert.equal(
      quantile(
        Array.from({ length: 1000 }, (_, i) => i + 1),
        0.99,
      ),
      990,
    );
    assert.throws(() => quantile([], 0.5));
  });

  it("never rounds a share up", () => {
    assert.deepEqual(
      [percent(999_999, 1_000_000), percent(1, 3), percent(5, 5), percent(0, 0)],
      ["99.9%", "33.3%", "100.0%", "n/a"],
    );
  });
});

import type { Plan } from "../src/domain/plan.ts";
import { plan, task } from "./support.ts";

const TASKS = 12;

/**
 * Twelve tasks that all want the same minutes and may each use either of two
 * resources. No budget that a test can afford settles it.
 */
export function crowdedPlan(): Plan {
  return plan({
    deadline: 1100,
    tasks: Array.from({ length: TASKS }, (_, i) =>
      task(`t${String(i + 1).padStart(2, "0")}`, {
        durationMinutes: 9 + (i % 5),
        mandatory: i % 3 !== 0,
        value: i % 3 === 0 ? 3 + i : null,
        assignment: { start: 1030 + 2 * i, bundleId: "b1" },
        bundles: [
          { id: "b1", resourceIds: ["r1"] },
          { id: "b2", resourceIds: ["r2"] },
        ],
      }),
    ),
  });
}

/** Seven tasks whose places collide: more than one turn of the worker, and still quick to prove. */
export function busyPlan(): Plan {
  return plan({
    tasks: Array.from({ length: 7 }, (_, i) =>
      task(`t${i}`, {
        durationMinutes: 8 + i,
        assignment: { start: 1020 + i, bundleId: "b1" },
        bundles: [{ id: "b1", resourceIds: [i % 3 === 0 ? "r1" : "r2"] }],
      }),
    ),
  });
}

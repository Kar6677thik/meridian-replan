import type { Assignment, Interval, Plan, Task, TaskStatus } from "../src/domain/plan.ts";
import { validatePlan } from "../src/domain/validate.ts";
import { plan, resource, task } from "./support.ts";

type Random = (belowExclusive: number) => number;

export interface Size {
  readonly maxTasks: number;
  readonly maxResources: number;
  readonly minHorizon: number;
  readonly maxHorizon: number;
  readonly maxDuration: number;
}

/** Small enough to try every candidate. */
export const TINY: Size = { maxTasks: 4, maxResources: 3, minHorizon: 5, maxHorizon: 12, maxDuration: 6 };

/** What the generator leans towards, so that every kind of difficulty really occurs. */
export const STRATA = [
  "contention",
  "tight deadline",
  "pins",
  "optional work",
  "blocked time",
  "alternatives",
  "started work",
  "dependencies",
] as const;
export type Stratum = (typeof STRATA)[number];

/** A valid plan that leans towards one stratum; it can show the others too. */
export function randomPlan(random: Random, size: Size, lean: Stratum): Plan {
  // Independent draws can put two pins on one minute, so refused plans are drawn again.
  for (;;) {
    const candidate = draw(random, size, lean);
    if (validatePlan(candidate).length === 0) return candidate;
  }
}

function draw(random: Random, size: Size, lean: Stratum): Plan {
  const chance = (stratum: Stratum, often: number, seldom: number): boolean =>
    random(100) < (lean === stratum ? often : seldom);
  const now = 1000;
  const horizon =
    lean === "tight deadline" ? size.minHorizon : size.minHorizon + random(size.maxHorizon - size.minHorizon + 1);
  const deadline = now + horizon;
  const resourceIds = Array.from(
    { length: lean === "contention" ? 1 : 1 + random(size.maxResources) },
    (_, i) => `r${i}`,
  );
  const span = (): Interval => {
    const start = now - 2 + random(horizon + 2);
    return { start, end: start + 1 + random(Math.ceil(horizon / 3)) };
  };
  // Ids are shuffled against the drawing order, so that no rule can lean on it.
  const count = lean === "contention" ? size.maxTasks : 1 + random(size.maxTasks);
  const ids = Array.from({ length: count }, (_, i) => String.fromCharCode(97 + i));
  for (let i = count - 1; i > 0; i -= 1) {
    const j = random(i + 1);
    [ids[i], ids[j]] = [ids[j] ?? "", ids[i] ?? ""];
  }
  const tasks = ids.map((id, index): Task => {
    const durationMinutes = 1 + random(size.maxDuration);
    const mandatory = !chance("optional work", 80, 45);
    const bundleCount = chance("alternatives", 80, 20) ? 2 : 1;
    const bundles = Array.from({ length: bundleCount }, (_, at) => {
      const used = resourceIds.filter(() => random(3) === 0);
      return { id: `b${at}`, resourceIds: used.length > 0 ? used : [resourceIds[random(resourceIds.length)] ?? ""] };
    });
    const status: TaskStatus = chance("started work", 45, 8)
      ? random(2) === 0
        ? "running"
        : "finished"
      : chance("pins", 50, 10)
        ? "pinned"
        : "planned";
    const start =
      status === "running"
        ? now - random(durationMinutes)
        : status === "finished"
          ? now - durationMinutes - random(4)
          : now - (random(8) === 0 ? 2 : 0) + random(horizon);
    const assignment: Assignment | null =
      status === "planned" && random(4) === 0 ? null : { start, bundleId: `b${random(bundleCount)}` };
    return task(id, {
      durationMinutes,
      mandatory,
      value: mandatory ? null : 1 + random(4),
      predecessorIds: ids.slice(0, index).filter(() => chance("dependencies", 60, 15)),
      bundles,
      status,
      assignment,
    });
  });
  const resources = resourceIds.map((id) =>
    resource(id, { blocked: Array.from({ length: chance("blocked time", 90, 20) ? 1 + random(2) : 0 }, span) }),
  );
  return plan({ now, deadline, resources, tasks });
}

/** Which kinds of difficulty a plan really has, measured from the plan and not from the lean it was drawn with. */
export function strataOf({ now, deadline, resources, tasks }: Plan): readonly Stratum[] {
  const open = tasks.filter(({ status }) => status !== "finished");
  const demand = (id: string): number =>
    open
      .filter(({ bundles }) => bundles.every(({ resourceIds }) => resourceIds.includes(id)))
      .reduce((sum, { durationMinutes }) => sum + durationMinutes, 0);
  const has: Readonly<Record<Stratum, boolean>> = {
    contention: resources.some(({ id }) => demand(id) > deadline - now),
    "tight deadline": tasks.some(
      ({ assignment, durationMinutes }) => assignment !== null && assignment.start + durationMinutes > deadline,
    ),
    pins: tasks.some(({ status }) => status === "pinned"),
    "optional work": tasks.some(({ mandatory }) => !mandatory),
    "blocked time": resources.some(({ blocked }) => blocked.some(({ start, end }) => start < deadline && end > now)),
    alternatives: tasks.some(({ bundles, status }) => status === "planned" && bundles.length > 1),
    "started work": tasks.some(({ status }) => status === "running" || status === "finished"),
    dependencies: tasks.some(({ predecessorIds }) => predecessorIds.length > 0),
  };
  return STRATA.filter((stratum) => has[stratum]);
}

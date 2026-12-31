import type { Plan, Resource, Task } from "../src/domain/plan.ts";

export function resource(id: string, changes: Partial<Resource> = {}): Resource {
  return { id, name: id.toUpperCase(), blocked: [], ...changes };
}

/** A valid 20-minute mandatory task on resource r1. */
export function task(id: string, changes: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    durationMinutes: 20,
    predecessorIds: [],
    bundles: [{ id: "b1", resourceIds: ["r1"] }],
    mandatory: true,
    value: null,
    assignment: null,
    status: "planned",
    ...changes,
  };
}

export function plan(changes: Partial<Plan> = {}): Plan {
  return {
    id: "demo",
    revision: 3,
    now: 1000,
    deadline: 1090,
    resources: [resource("r1"), resource("r2")],
    tasks: [task("t1"), task("t2")],
    ...changes,
  };
}

/** Mulberry32: a small generator, so a failing case can be repeated from its seed. */
export function seededRandom(seed: number): (belowExclusive: number) => number {
  let state = seed;
  return (belowExclusive) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * belowExclusive);
  };
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Plan } from "../../src/domain/plan.ts";
import { decodeSnapshot, encodeSnapshot, MAX_SNAPSHOT_CHARS } from "../../src/domain/snapshot.ts";
import { validatePlan } from "../../src/domain/validate.ts";
import { plan, resource, seededRandom, task } from "../support.ts";

const errorsOf = (text: string): [string, string][] => {
  const result = decodeSnapshot(text);
  return result.ok ? [] : result.errors.map(({ code, path }) => [code, path]);
};
/** Re-encodes a valid snapshot with other values at some paths; undefined removes the field. */
const edited = (changes: Readonly<Record<string, unknown>>): string => {
  const snapshot: unknown = JSON.parse(encodeSnapshot(plan()));
  for (const [path, value] of Object.entries(changes)) {
    const keys = path.split(".");
    const last = keys.pop() ?? "";
    const parent = keys.reduce<unknown>((at, key) => Reflect.get(Object(at), key), snapshot);
    assert.ok(typeof parent === "object" && parent !== null, path);
    Reflect.set(parent, last, value);
  }
  return JSON.stringify(snapshot);
};

describe("snapshots", () => {
  it("round-trips random valid plans, revision included, to identical text", () => {
    const random = seededRandom(42);
    for (let round = 0; round < 300; round += 1) {
      const original = randomPlan(random);
      assert.deepEqual(validatePlan(original), [], JSON.stringify(original));
      const text = encodeSnapshot(original);
      const result = decodeSnapshot(text);
      assert.ok(result.ok, JSON.stringify(result));
      assert.deepEqual(result.plan, original);
      assert.equal(encodeSnapshot(result.plan), text);
    }
  });

  it("refuses other schema versions before looking at the body", () => {
    for (const version of [0, 2, "1", null]) {
      const text = JSON.stringify({ format: "meridian-plan", schemaVersion: version, plan: { shape: "unknown" } });
      assert.deepEqual(errorsOf(text), [["unsupported_schema", "schemaVersion"]]);
    }
    assert.deepEqual(errorsOf('{"format":"meridian-plan"}'), [["unsupported_schema", "schemaVersion"]]);
  });

  it("refuses text that is not a plan file", () => {
    assert.deepEqual(errorsOf("title | minutes"), [["not_json", ""]]);
    for (const text of ["null", "[]", "3", "{}", '{"format":"other","schemaVersion":1}']) {
      assert.deepEqual(errorsOf(text), [["not_a_plan_snapshot", "format"]], text);
    }
    assert.deepEqual(errorsOf(" ".repeat(MAX_SNAPSHOT_CHARS + 1)), [["too_large", ""]]);
  });

  it("reports every wrong, missing and unknown field with its path", () => {
    const text = edited({
      extra: 1,
      "plan.now": "1000",
      "plan.resources.0.blocked": [7],
      "plan.tasks.0.title": undefined,
      "plan.tasks.0.status": "paused",
      "plan.tasks.1.assignment": { start: 1000, bundleId: "b1", end: 1020 },
    });
    assert.deepEqual(errorsOf(text), [
      ["unknown_field", "extra"],
      ["wrong_type", "plan.now"],
      ["wrong_type", "plan.resources[0].blocked[0]"],
      ["missing_field", "plan.tasks[0].title"],
      ["wrong_type", "plan.tasks[0].status"],
      ["unknown_field", "plan.tasks[1].assignment.end"],
    ]);
  });

  it("reports a missing plan once", () => {
    assert.deepEqual(errorsOf(edited({ plan: undefined })), [["missing_field", "plan"]]);
  });

  it("does not accept inherited names as fields", () => {
    const text = '{"format":"meridian-plan","schemaVersion":1,"plan":{"__proto__":{"id":"x"}}}';
    assert.ok(errorsOf(text).some(([code, path]) => code === "missing_field" && path === "plan.id"));
  });

  it("applies the plan rules to a well-formed file", () => {
    const text = edited({ "plan.tasks.0.predecessorIds": ["t2"], "plan.tasks.1.predecessorIds": ["t1"] });
    assert.deepEqual(errorsOf(text), [["dependency_cycle", "plan.tasks[0].predecessorIds"]]);
  });
});

/** Valid by construction: dependencies point backwards and pins use separate slots. */
function randomPlan(random: (belowExclusive: number) => number): Plan {
  const resources = Array.from({ length: 1 + random(8) }, (_, i) =>
    resource(`r${i}`, {
      name: ["Maya", "Główna scena", 'Quote " slash \\', "舞台"][random(4)] ?? "",
      blocked: Array.from({ length: random(3) }, () => {
        const start = random(900);
        return { start, end: start + 1 + random(30) };
      }),
    }),
  );
  const tasks = Array.from({ length: random(13) }, (_, i) => {
    const mandatory = random(2) === 0;
    const pinned = random(3) === 0;
    return task(`t${i}`, {
      durationMinutes: 1 + random(10),
      predecessorIds: Array.from({ length: i }, (_, j) => `t${j}`).filter(() => random(4) === 0),
      bundles: [{ id: "main", resourceIds: [`r${random(resources.length)}`] }],
      mandatory,
      value: mandatory ? null : 1 + random(1000),
      assignment: pinned || random(2) === 0 ? { start: 1000 + i * 10, bundleId: "main" } : null,
      status: pinned ? "pinned" : "planned",
    });
  });
  return plan({ revision: random(1_000_000), now: 1000, deadline: 1000 + random(241), resources, tasks });
}

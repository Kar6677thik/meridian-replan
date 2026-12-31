import assert from "node:assert/strict";
import type { EditProblem, EditResult } from "../../src/application/edit-result.ts";
import type { Plan, Task } from "../../src/domain/plan.ts";

/** The plan after an edit that has to be accepted. */
export function edited(result: EditResult): Plan {
  assert.ok(result.ok, JSON.stringify(result));
  return result.plan;
}

export function taskAfter(result: EditResult, taskId: string): Task {
  const task = edited(result).tasks.find(({ id }) => id === taskId);
  assert.ok(task !== undefined);
  return task;
}

/** The name of a refusal, which always comes with words for the organizer. */
export function refusal(result: EditResult): EditProblem {
  assert.ok(!result.ok, "the edit was accepted");
  assert.notEqual(result.message, "");
  return result.code;
}

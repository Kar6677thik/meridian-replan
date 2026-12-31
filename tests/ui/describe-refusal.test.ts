import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeRefusal, describeStepRefusal } from "../../src/ui/describe-refusal.ts";

const stale = { ok: false, code: "stale_revision", stored: { planId: "demo", revision: 7 } } as const;
const failed = { ok: false, code: "storage_failed", message: "The disk is full." } as const;

describe("describeRefusal", () => {
  it("offers to rescue the edits when another tab was faster", () => {
    const problem = describeRefusal(stale);
    assert.equal(problem.wayOut, "drop_edit");
    assert.equal(problem.details[0], "Revision 7 of plan demo is saved now.");
    assert.equal(describeRefusal({ ...stale, stored: null }).details[0], "No plan is saved any more.");
  });

  it("says that nothing is saved when storage fails, with the reason", () => {
    assert.deepEqual(describeRefusal(failed), {
      summary: "The plan is NOT saved. Whatever was saved before is unchanged.",
      details: ["The disk is full."],
    });
  });
});

describe("describeStepRefusal", () => {
  it("leads from an outdated repair to a new search, and from the other steps to the saved plan", () => {
    const apply = describeStepRefusal("apply", stale);
    assert.match(apply.summary, /^The repair was not applied, because the plan was changed elsewhere/);
    assert.equal(apply.details[0], "Revision 7 of plan demo is saved now.");
    assert.equal(apply.wayOut, "load_and_repair");
    assert.equal(describeStepRefusal("report", stale).wayOut, "load");
    assert.match(describeStepRefusal("report", stale).summary, /^The delay was not recorded/);
    assert.equal(describeStepRefusal("undo", stale).wayOut, "load");
    assert.match(describeStepRefusal("undo", stale).summary, /^Nothing was undone/);
  });

  it("says that the plan is unchanged after every other refusal", () => {
    const violation = { code: "double_booked", taskId: "t1", otherTaskId: "t2", message: "Both at once." } as const;
    const defect = describeStepRefusal("apply", { ok: false, code: "defective_suggestion", violations: [violation] });
    assert.deepEqual(defect.details, ["Both at once."]);
    const deadline = describeStepRefusal("apply", { ok: false, code: "deadline_not_confirmed", newDeadline: 1095 });
    const nothing = describeStepRefusal("undo", { ok: false, code: "nothing_to_undo" });
    for (const { summary, wayOut } of [defect, deadline, nothing]) {
      assert.match(summary, /The saved plan is unchanged\.$/);
      assert.equal(wayOut, undefined);
    }
    assert.deepEqual(describeStepRefusal("apply", failed), describeRefusal(failed));
  });
});

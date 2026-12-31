import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UndoPreview } from "../../src/application/apply-repair.ts";
import { describeReleasedPins, describeUndo } from "../../src/ui/describe-undo.ts";
import { plan, resource, task } from "../support.ts";

const at = (start: number) => ({ start, bundleId: "b1" });

const preview = (changes: Partial<UndoPreview>): UndoPreview => ({
  ok: true,
  plan: plan({
    resources: [resource("r1", { name: "Maya" })],
    tasks: [task("t1", { title: "Demo", assignment: at(1000) }), task("t2", { title: "Pitch", status: "pinned" })],
  }),
  deadline: null,
  tasks: [],
  conflicts: [],
  ...changes,
});

describe("describeUndo", () => {
  it("lists the deadline, every place and every pin that would change", () => {
    const demo = { taskId: "t1", title: "Demo", pin: null };
    const words = describeUndo(
      preview({
        deadline: { from: 1095, to: 1090 },
        tasks: [
          { ...demo, from: at(1010), to: at(1000) },
          { ...demo, from: at(1010), to: at(1000), pin: "lost" },
          { ...demo, from: at(1000), to: at(1000), pin: "lost" },
          { ...demo, from: null, to: at(1000), pin: "restored" },
          { ...demo, from: at(1010), to: null },
        ],
      }),
    );
    assert.deepEqual(words, [
      "The deadline goes back from 18:15 to 18:10.",
      '"Demo" goes back to 16:40 to 17:00 on Maya. Its time now is 16:50 to 17:10 on Maya.',
      '"Demo" goes back to 16:40 to 17:00 on Maya. Its time now is 16:50 to 17:10 on Maya. The pin that you set since then is lost.',
      '"Demo" stays at 16:40 to 17:00 on Maya. The pin that you set since then is lost.',
      '"Demo" gets its earlier time back: 16:40 to 17:00 on Maya. Its pin comes back.',
      '"Demo" loses its time, 16:50 to 17:10 on Maya.',
    ]);
    assert.deepEqual(describeUndo(preview({})), []);
  });
});

describe("describeReleasedPins", () => {
  it("names the pins that do not come back, and no pin that does", () => {
    assert.match(describeReleasedPins(preview({}), ["t1", "t2"]), /^You released the pin on "Demo" while/);
  });

  it("still warns when the page does not know which pins were released", () => {
    for (const released of [[], ["t2"]]) {
      assert.match(describeReleasedPins(preview({}), released), /^If you released a pin .* does not come back\.$/);
    }
  });
});

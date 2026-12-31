import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Plan } from "../../src/domain/plan.ts";
import { commandFor, focusTarget, type KeyPress } from "../../src/ui/timeline-keys.ts";
import { edited } from "../application/edits.ts";
import { plan, task } from "../support.ts";

const press = (key: string, changes: Partial<KeyPress> = {}): KeyPress => {
  return { key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...changes };
};
const two = [
  { id: "b1", resourceIds: ["r1"] },
  { id: "b2", resourceIds: ["r2"] },
];
const placed = plan({ tasks: [task("t1", { bundles: two, assignment: { start: 1030, bundleId: "b1" } })] });

function after(before: Plan, key: string, changes: Partial<KeyPress> = {}): Plan {
  const command = commandFor(press(key, changes));
  assert.ok(command?.kind === "edit", key);
  return edited(command.edit(before, "t1"));
}

describe("commandFor", () => {
  it("moves by one minute, and by five with Shift", () => {
    const starts = [
      after(placed, "ArrowLeft"),
      after(placed, "ArrowRight"),
      after(placed, "ArrowLeft", { shiftKey: true }),
      after(placed, "ArrowRight", { shiftKey: true }),
    ].map(({ tasks }) => tasks[0]?.assignment?.start);
    assert.deepEqual(starts, [1029, 1031, 1025, 1035]);
  });

  it("changes the alternative, pins, unpins and clears the place", () => {
    assert.equal(after(placed, "b").tasks[0]?.assignment?.bundleId, "b2");
    for (const key of ["p", "P"]) {
      const pinned = after(placed, key);
      assert.equal(pinned.tasks[0]?.status, "pinned");
      assert.deepEqual(after(pinned, key), placed);
    }
    for (const key of ["Delete", "Backspace"]) assert.equal(after(placed, key).tasks[0]?.assignment, null);
  });

  it("walks through the tasks and opens one", () => {
    const kinds = ["ArrowUp", "ArrowDown", "Home", "End", "Enter"].map((key) => commandFor(press(key)));
    assert.deepEqual(kinds, [
      { kind: "focus", to: "previous" },
      { kind: "focus", to: "next" },
      { kind: "focus", to: "first" },
      { kind: "focus", to: "last" },
      { kind: "open" },
    ]);
  });

  it("leaves every other key and all browser shortcuts alone", () => {
    for (const key of ["Tab", " ", "a", "Escape"]) assert.equal(commandFor(press(key)), null);
    for (const modifier of ["ctrlKey", "altKey", "metaKey"]) {
      for (const key of ["p", "ArrowLeft", "Backspace"]) {
        assert.equal(commandFor(press(key, { [modifier]: true })), null);
      }
    }
  });
});

describe("focusTarget", () => {
  it("goes to the neighbours and the ends without wrapping", () => {
    const order = ["a", "b", "c"];
    assert.equal(focusTarget(order, "b", "previous"), "a");
    assert.equal(focusTarget(order, "b", "next"), "c");
    assert.equal(focusTarget(order, "a", "previous"), "a");
    assert.equal(focusTarget(order, "c", "next"), "c");
    assert.equal(focusTarget(order, "b", "first"), "a");
    assert.equal(focusTarget(order, "b", "last"), "c");
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addResource,
  blockTime,
  removeResource,
  renameResource,
  setDeadline,
  unblockTime,
  updateNow,
} from "../../src/application/edit-session.ts";
import { exportEdit, saveEdit } from "../../src/application/saved-plan.ts";
import { MAX_NOW } from "../../src/domain/plan.ts";
import { encodeSnapshot } from "../../src/domain/snapshot.ts";
import { createMemoryPlanStore } from "../../src/storage/memory-plan-store.ts";
import { plan, resource, task } from "../support.ts";
import { edited, refusal } from "./edits.ts";

describe("updateNow", () => {
  it("records the time even when that leaves work in the past or the deadline behind", () => {
    const running = plan({ tasks: [task("t1", { status: "running", assignment: { start: 990, bundleId: "b1" } })] });
    assert.deepEqual(edited(updateNow(running, 1015)), { ...running, now: 1015 });
    assert.equal(edited(updateNow(plan(), 1200)).now, 1200);
  });

  it("refuses what is not a minute of the session's two days", () => {
    for (const now of [-1, 10.5, MAX_NOW + 1, Number.NaN]) {
      assert.equal(refusal(updateNow(plan(), now)), "invalid_time");
    }
  });
});

describe("setDeadline", () => {
  it("accepts a deadline from now to four hours away", () => {
    assert.equal(edited(setDeadline(plan(), 1000)).deadline, 1000);
    assert.equal(edited(setDeadline(plan(), 1240)).deadline, 1240);
    assert.equal(refusal(setDeadline(plan(), 999)), "deadline_before_now");
    assert.equal(refusal(setDeadline(plan(), 1241)), "horizon_too_long");
    assert.equal(refusal(setDeadline(plan(), Number.NaN)), "invalid_time");
  });
});

describe("resources", () => {
  it("can be added and renamed", () => {
    const added = edited(addResource(plan(), " Main stage "));
    assert.deepEqual(added.resources, [resource("r1"), resource("r2"), resource("r3", { name: "Main stage" })]);
    const renamed = edited(renameResource(added, "r3", " Side stage "));
    assert.deepEqual(renamed.resources[2], resource("r3", { name: "Side stage" }));
  });

  it("need a name, and there are at most eight", () => {
    const full = plan({ resources: Array.from({ length: 8 }, (_, index) => resource(`r${index + 1}`)) });
    assert.equal(refusal(addResource(full, "One more")), "too_many_resources");
    assert.equal(refusal(addResource(plan(), " ")), "blank_name");
    assert.equal(refusal(addResource(plan(), "x".repeat(201))), "name_too_long");
    assert.equal(refusal(renameResource(plan(), "r1", " ")), "blank_name");
    assert.equal(refusal(renameResource(plan(), "r1", "x".repeat(201))), "name_too_long");
    assert.equal(refusal(renameResource(plan(), "r9", "New")), "unknown_resource");
  });

  it("can only be removed once no task can use them", () => {
    assert.deepEqual(edited(removeResource(plan(), "r2")).resources, [resource("r1")]);
    const result = removeResource(plan(), "r1");
    assert.equal(refusal(result), "resource_in_use");
    assert.ok(!result.ok && result.message.includes('"Task t1", "Task t2"'));
    assert.equal(refusal(removeResource(plan(), "r9")), "unknown_resource");
  });
});

describe("blocked time", () => {
  const lunch = { start: 1010, end: 1020 };

  it("can be added and taken away again", () => {
    const blocked = edited(blockTime(plan(), "r2", lunch));
    assert.deepEqual(blocked.resources, [resource("r1"), resource("r2", { blocked: [lunch] })]);
    const twice = edited(blockTime(blocked, "r2", { start: 1010, end: 1021 }));
    assert.deepEqual(edited(unblockTime(twice, "r2", { start: 1010, end: 1021 })), blocked);
    assert.deepEqual(edited(unblockTime(blocked, "r2", { ...lunch })), plan());
  });

  it("has to be a stretch of time that is not blocked already", () => {
    assert.equal(refusal(blockTime(plan(), "r2", { start: 1010, end: 1010 })), "invalid_blocked_interval");
    assert.equal(refusal(blockTime(plan(), "r2", { start: Number.NaN, end: 1010 })), "invalid_blocked_interval");
    assert.equal(refusal(blockTime(edited(blockTime(plan(), "r2", lunch)), "r2", lunch)), "already_blocked");
    assert.equal(refusal(blockTime(plan(), "r9", lunch)), "unknown_resource");
  });
});

describe("a draft of several edits", () => {
  it("is saved as exactly one revision", async () => {
    const store = createMemoryPlanStore();
    await store.save(plan({ revision: 3 }), null);
    const later = edited(updateNow(plan({ revision: 3 }), 1005));
    const draft = edited(addResource(later, "Stage"));
    const outcome = await saveEdit(store, draft);
    assert.deepEqual(outcome, { ok: true, plan: { ...draft, revision: 4 } });
  });

  it("can be exported when it cannot be saved, under the revision it would have had", () => {
    const draft = edited(updateNow(plan({ revision: 3 }), 1005));
    assert.deepEqual(exportEdit(draft), { ok: true, text: encodeSnapshot({ ...draft, revision: 4 }) });
    const late = exportEdit(edited(updateNow(plan(), 1091)));
    assert.deepEqual(!late.ok && late.errors.map(({ code }) => code), ["deadline_before_now"]);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type LoadOutcome, type RepairStore, type StoreOutcome, versionOf } from "../../src/application/plan-store.ts";
import { type Protection, type StorageProtection, watchStore } from "../../src/application/watched-store.ts";
import type { Plan } from "../../src/domain/plan.ts";
import { createMemoryPlanStore } from "../../src/storage/memory-plan-store.ts";
import { plan } from "../support.ts";

const FAILED = { ok: false, code: "storage_failed", message: "The disk is full." } as const;
const EMPTIED = { ok: false, code: "stale_revision", stored: null } as const;

/** A store that gives the listed answers in turn, so every failure can be put exactly where a test needs it. */
function scripted(answers: { loads?: LoadOutcome[]; saves?: StoreOutcome[] }): RepairStore {
  const next = <Outcome>(list: Outcome[] | undefined): Outcome => {
    const answer = list?.shift();
    assert.ok(answer !== undefined, "the script has no answer left");
    return answer;
  };
  return {
    load: async () => next(answers.loads),
    loadBeforeRepair: async () => loaded(null),
    save: async () => next(answers.saves),
  };
}

/** Answers "refused" to a check and "granted" to a request, and records both. */
function recordingProtection(): StorageProtection & { readonly asked: string[] } {
  const asked: string[] = [];
  const answer = (question: string, value: Protection) => async () => {
    asked.push(question);
    return value;
  };
  return { asked, check: answer("check", "refused"), request: answer("request", "granted") };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));
const loaded = (value: Plan | null): LoadOutcome => ({ ok: true, plan: value });

describe("asking for protection", () => {
  it("asks once, after the first save that succeeds", async () => {
    const protection = recordingProtection();
    const { store, state } = watchStore(scripted({ saves: [FAILED, { ok: true }, { ok: true }] }), protection);
    await store.save(plan(), null);
    await settled();
    assert.deepEqual(protection.asked, []);
    await store.save(plan(), null);
    await store.save(plan({ revision: 4 }), versionOf(plan()));
    await settled();
    assert.deepEqual(protection.asked, ["request"]);
    assert.equal(state.current().protection, "granted");
  });

  it("only looks the answer up when a saved plan is opened, and not at all without one", async () => {
    const protection = recordingProtection();
    const { store, state } = watchStore(scripted({ loads: [loaded(null), loaded(plan())] }), protection);
    await store.load();
    await settled();
    assert.deepEqual(protection.asked, []);
    assert.equal(state.current().protection, null);
    await store.load();
    await settled();
    assert.deepEqual(protection.asked, ["check"]);
    assert.equal(state.current().protection, "refused");
  });

  it("does not hold up a save while the browser waits for an answer", async () => {
    const never = () => new Promise<Protection>(() => {});
    const { store, state } = watchStore(scripted({ saves: [{ ok: true }] }), { check: never, request: never });
    assert.deepEqual(await store.save(plan(), null), { ok: true });
    assert.equal(state.current().protection, null);
  });

  it("ignores an old answer that arrives after the request", async () => {
    let answerCheck = (_: Protection): void => {};
    const protection: StorageProtection = {
      check: () =>
        new Promise((resolve) => {
          answerCheck = resolve;
        }),
      request: async () => "granted",
    };
    const { store, state } = watchStore(scripted({ loads: [loaded(plan())], saves: [{ ok: true }] }), protection);
    await store.load();
    await store.save(plan({ revision: 4 }), versionOf(plan()));
    await settled();
    answerCheck("refused");
    await settled();
    assert.equal(state.current().protection, "granted");
  });
});

describe("a plan that did not reach storage", () => {
  const watch = (answers: Parameters<typeof scripted>[0]) => watchStore(scripted(answers), recordingProtection());
  const edited = plan({ revision: 4, deadline: 1095 });

  it("passes every outcome on unchanged", async () => {
    const { store } = watch({ loads: [FAILED, loaded(plan())], saves: [FAILED, EMPTIED, { ok: true }] });
    assert.deepEqual([await store.load(), await store.load()], [FAILED, loaded(plan())]);
    const saves = [await store.save(plan(), null), await store.save(plan(), null), await store.save(plan(), null)];
    assert.deepEqual(saves, [FAILED, EMPTIED, { ok: true }]);
  });

  it("lets a repair be remembered for an undo", async () => {
    const { store } = watchStore(createMemoryPlanStore(), recordingProtection());
    await store.save(plan(), null);
    await store.save(edited, versionOf(plan()), "remember");
    assert.deepEqual(await store.loadBeforeRepair(), loaded(plan()));
  });

  it("is offered after a failed save, with the reason, until a save succeeds", async () => {
    const { store, state } = watch({ loads: [loaded(plan())], saves: [FAILED, { ok: true }] });
    let changes = 0;
    const stop = state.subscribe(() => {
      changes += 1;
    });
    await store.save(edited, versionOf(plan()));
    assert.deepEqual(state.current().unsaved, { plan: edited, reason: "The disk is full." });
    assert.equal(changes, 1);
    await store.load();
    assert.deepEqual(state.current().unsaved?.plan, edited, "loading the older saved plan rescues nothing");
    stop();
    const heard = changes;
    await store.save(edited, versionOf(plan()));
    assert.equal(state.current().unsaved, null);
    await settled();
    assert.equal(changes, heard, "a listener that left is not called");
  });

  it("is offered when the browser emptied storage: the edit, or else the plan this tab holds", async () => {
    const other = plan({ id: "other", revision: 0 });
    for (const [attempted, offered] of [
      [edited, edited],
      [other, plan()],
    ] as const) {
      const { store, state } = watch({ loads: [loaded(plan())], saves: [EMPTIED] });
      await store.load();
      await store.save(attempted, versionOf(plan()));
      assert.deepEqual(state.current().unsaved?.plan, offered);
      assert.match(state.current().unsaved?.reason ?? "", /no longer has the saved plan/);
    }
  });

  it("is offered when a plan that was there cannot be loaded any more", async () => {
    for (const later of [loaded(null), FAILED]) {
      const { store, state } = watch({ loads: [loaded(plan()), later, loaded(plan())] });
      await store.load();
      assert.equal(state.current().unsaved, null);
      await store.load();
      assert.deepEqual(state.current().unsaved?.plan, plan());
      await store.load();
      assert.equal(state.current().unsaved, null, "it is back, so nothing is unsaved");
    }
  });

  it("keeps the newest edit on offer when loading fails as well", async () => {
    const { store, state } = watch({ loads: [loaded(plan()), FAILED], saves: [FAILED] });
    await store.load();
    await store.save(edited, versionOf(plan()));
    await store.load();
    assert.deepEqual(state.current().unsaved?.plan, edited);
  });

  it("does not take another tab's plan for its own because the revision is the same", async () => {
    const theirs = plan({ revision: 4, deadline: 1080 });
    const { store, state } = watch({ loads: [loaded(plan()), loaded(theirs)], saves: [FAILED] });
    await store.load();
    await store.save(edited, versionOf(plan()));
    await store.load();
    assert.deepEqual(state.current().unsaved?.plan, edited);
  });

  it("is not claimed when there never was one, or when another tab merely saved first", async () => {
    const stale = { ok: false, code: "stale_revision", stored: { planId: "demo", revision: 9 } } as const;
    const { store, state } = watch({ loads: [FAILED, loaded(null), loaded(plan())], saves: [stale] });
    await store.load();
    await store.load();
    await store.load();
    await store.save(edited, versionOf(plan()));
    assert.equal(state.current().unsaved, null);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type PlanStore, type StorageFailure, versionOf } from "../../src/application/plan-store.ts";
import { createPlan, exportPlan, importPlan, saveEdit } from "../../src/application/saved-plan.ts";
import type { PasteSession } from "../../src/domain/paste.ts";
import type { Plan } from "../../src/domain/plan.ts";
import { encodeSnapshot } from "../../src/domain/snapshot.ts";
import { createMemoryPlanStore } from "../../src/storage/memory-plan-store.ts";
import { plan, seededRandom, task } from "../support.ts";

const session: PasteSession = { planId: "fresh", now: 990, deadline: 1080 };
const rows = "Fix login | 25 | Maya\nRehearse | 15 | Stage | Fix login";

const storeWith = async (saved: Plan): Promise<PlanStore> => {
  const store = createMemoryPlanStore();
  assert.deepEqual(await store.save(saved, null), { ok: true });
  return store;
};
const planIn = async (store: PlanStore): Promise<Plan | null> => {
  const loaded = await store.load();
  assert.ok(loaded.ok);
  return loaded.plan;
};
const failure: StorageFailure = { ok: false, code: "storage_failed", message: "The disk is full." };
const brokenStore: PlanStore = { load: async () => failure, save: async () => failure };

describe("createPlan", () => {
  it("saves pasted rows as revision 0", async () => {
    const store = createMemoryPlanStore();
    const outcome = await createPlan(store, rows, session, null);
    assert.ok(outcome.ok, JSON.stringify(outcome));
    assert.deepEqual(versionOf(outcome.plan), { planId: "fresh", revision: 0 });
    assert.deepEqual(
      outcome.plan.tasks.map(({ title }) => title),
      ["Fix login", "Rehearse"],
    );
    assert.deepEqual(await planIn(store), outcome.plan);
  });

  it("returns the line errors and saves nothing", async () => {
    const store = await storeWith(plan());
    const outcome = await createPlan(store, "A | ten | Maya", session, versionOf(plan()));
    assert.ok(!outcome.ok && outcome.code === "invalid_paste");
    assert.deepEqual(
      outcome.errors.map(({ code, line }) => [code, line]),
      [["invalid_minutes", 1]],
    );
    assert.deepEqual(await planIn(store), plan());
  });

  it("replaces a saved plan only once the organizer agrees to lose that one", async () => {
    const store = await storeWith(plan({ revision: 3 }));
    const refused = await createPlan(store, rows, session, null);
    const stored = { planId: "demo", revision: 3 };
    assert.deepEqual(refused, { ok: false, code: "replacement_not_confirmed", stored });
    assert.deepEqual(await planIn(store), plan({ revision: 3 }));

    const outcome = await createPlan(store, rows, session, stored);
    assert.ok(outcome.ok);
    assert.equal(outcome.plan.revision, 0);
    assert.deepEqual(await planIn(store), outcome.plan);
  });

  it("asks again when the plan changed after the organizer agreed", async () => {
    const store = await storeWith(plan({ revision: 3 }));
    const agreed = versionOf(plan({ revision: 3 }));
    const edited = await saveEdit(store, plan({ revision: 3, deadline: 1095 }));
    assert.ok(edited.ok);
    assert.deepEqual(await createPlan(store, rows, session, agreed), {
      ok: false,
      code: "replacement_not_confirmed",
      stored: { planId: "demo", revision: 4 },
    });
    assert.deepEqual(await planIn(store), edited.plan);
  });

  it("reports a storage failure", async () => {
    assert.deepEqual(await createPlan(brokenStore, rows, session, null), failure);
  });
});

describe("saveEdit", () => {
  it("saves the next revision and returns it", async () => {
    const store = await storeWith(plan({ revision: 3 }));
    const outcome = await saveEdit(store, plan({ revision: 3, deadline: 1095 }));
    assert.deepEqual(outcome, { ok: true, plan: plan({ revision: 4, deadline: 1095 }) });
    assert.deepEqual(await planIn(store), plan({ revision: 4, deadline: 1095 }));
  });

  it("returns every diagnostic and keeps the saved plan", async () => {
    const store = await storeWith(plan());
    const outcome = await saveEdit(store, plan({ tasks: [task("t1", { title: "", durationMinutes: 0 })] }));
    assert.ok(!outcome.ok && outcome.code === "invalid_plan");
    assert.deepEqual(
      outcome.errors.map(({ code }) => code),
      ["blank_name", "invalid_duration"],
    );
    assert.deepEqual(await planIn(store), plan());
  });

  it("refuses to count past the last exact revision", async () => {
    const last = plan({ revision: Number.MAX_SAFE_INTEGER });
    const outcome = await saveEdit(await storeWith(last), last);
    assert.ok(!outcome.ok && outcome.code === "invalid_plan");
    assert.deepEqual(
      outcome.errors.map(({ code }) => code),
      ["invalid_revision"],
    );
  });

  it("refuses the second of two tabs, which can reload and save again", async () => {
    const store = await storeWith(plan({ revision: 3 }));
    const [first, second] = [await planIn(store), await planIn(store)];
    assert.ok(first !== null && second !== null);

    const accepted = await saveEdit(store, { ...first, deadline: 1095 });
    assert.ok(accepted.ok);
    assert.deepEqual(await saveEdit(store, { ...second, now: 1001 }), {
      ok: false,
      code: "stale_revision",
      stored: { planId: "demo", revision: 4 },
    });
    assert.deepEqual(await planIn(store), accepted.plan);

    const retried = await saveEdit(store, { ...accepted.plan, now: 1001 });
    assert.deepEqual(retried, { ok: true, plan: plan({ revision: 5, deadline: 1095, now: 1001 }) });
  });

  it("refuses a tab whose plan was replaced by another at the same revision", async () => {
    const store = await storeWith(plan({ revision: 0 }));
    const replaced = await createPlan(store, rows, session, versionOf(plan({ revision: 0 })));
    assert.ok(replaced.ok);
    assert.deepEqual(await saveEdit(store, plan({ revision: 0 })), {
      ok: false,
      code: "stale_revision",
      stored: { planId: "fresh", revision: 0 },
    });
    assert.deepEqual(await planIn(store), replaced.plan);
  });

  it("reports a storage failure", async () => {
    assert.deepEqual(await saveEdit(brokenStore, plan()), failure);
  });

  it("advances by one and loses no accepted edit, whatever two tabs do", async () => {
    const random = seededRandom(20261227);
    const seen = { accepted: 0, stale: 0, raced: 0 };
    for (let round = 0; round < 200; round += 1) {
      // Every edit appends a mark to the title. The model is just the list of accepted marks.
      const start = plan({ revision: random(5), tasks: [task("t1", { title: "start" })] });
      const store = await storeWith(start);
      const marks = ["start"];
      const tabs = [start, start];
      const titleOf = (held: Plan | undefined) => held?.tasks[0]?.title;

      for (let step = 0; step < 20; step += 1) {
        const context = `round ${round}, step ${step}`;
        const tab = random(2);
        const action = random(3);
        if (action === 0) {
          tabs[tab] = (await planIn(store)) ?? start;
          continue;
        }
        const writers = action === 1 ? [tab] : [tab, 1 - tab];
        const fresh = writers.filter((writer) => titleOf(tabs[writer]) === marks.join(" "));
        const saves = await Promise.all(
          writers.map(async (writer) => {
            const held = tabs[writer] ?? start;
            const mark = `${step}.${writer}`;
            const title = `${titleOf(held)} ${mark}`;
            return { writer, mark, outcome: await saveEdit(store, { ...held, tasks: [task("t1", { title })] }) };
          }),
        );
        const won = saves.filter(({ outcome }) => outcome.ok);
        assert.equal(won.length, Math.min(fresh.length, 1), context);
        for (const { writer, mark, outcome } of saves) {
          if (outcome.ok) {
            assert.ok(fresh.includes(writer), context);
            marks.push(mark);
            tabs[writer] = outcome.plan;
          } else {
            assert.equal(outcome.code, "stale_revision", context);
          }
        }
        seen.accepted += won.length;
        seen.stale += saves.length - won.length;
        if (fresh.length === 2) seen.raced += 1;

        const stored = await planIn(store);
        assert.equal(titleOf(stored ?? undefined), marks.join(" "), context);
        assert.equal(stored?.revision, start.revision + marks.length - 1, context);
      }
    }
    assert.ok(Math.min(seen.accepted, seen.stale, seen.raced) > 100, `too few of one case: ${JSON.stringify(seen)}`);
  });
});

describe("importPlan", () => {
  it("restores the exact revision into empty storage", async () => {
    const store = createMemoryPlanStore();
    assert.deepEqual(await importPlan(store, encodeSnapshot(plan({ revision: 41 })), null), {
      ok: true,
      plan: plan({ revision: 41 }),
    });
    assert.deepEqual(await planIn(store), plan({ revision: 41 }));
  });

  it("leaves the saved plan alone when the file is refused, even with consent", async () => {
    const store = await storeWith(plan());
    const newer = JSON.stringify({ format: "meridian-plan", schemaVersion: 2, plan: {} });
    const invalid = encodeSnapshot(plan({ deadline: 0 }));
    for (const [text, code] of [
      ["not a file", "not_json"],
      [newer, "unsupported_schema"],
      [invalid, "deadline_before_now"],
    ] as const) {
      const outcome = await importPlan(store, text, versionOf(plan()));
      assert.ok(!outcome.ok && outcome.code === "invalid_snapshot");
      assert.deepEqual(
        outcome.errors.map((error) => error.code),
        [code],
      );
      assert.deepEqual(await planIn(store), plan());
    }
  });

  it("replaces a different plan only with consent, and keeps the file's revision", async () => {
    const store = await storeWith(plan({ revision: 7 }));
    const file = plan({ id: "other", revision: 2 });
    const stored = { planId: "demo", revision: 7 };
    assert.deepEqual(await importPlan(store, encodeSnapshot(file), null), {
      ok: false,
      code: "replacement_not_confirmed",
      stored,
    });
    assert.deepEqual(await planIn(store), plan({ revision: 7 }));
    assert.deepEqual(await importPlan(store, encodeSnapshot(file), stored), { ok: true, plan: file });
    assert.deepEqual(await planIn(store), file);
  });

  it("gives an older copy of the same plan a new revision, so a tab from before cannot overwrite it", async () => {
    const store = await storeWith(plan({ revision: 4 }));
    const openTab = plan({ revision: 4 });
    const older = plan({ revision: 3, deadline: 1080 });
    const restored = await importPlan(store, encodeSnapshot(older), versionOf(openTab));
    assert.deepEqual(restored, { ok: true, plan: { ...older, revision: 5 } });

    // Restored as revision 3, this edit would become a second revision 4 and the open tab could replace it.
    const edited = await saveEdit(store, { ...older, revision: 5, now: 1001 });
    assert.ok(edited.ok);
    const late = await saveEdit(store, openTab);
    assert.equal(!late.ok && late.code, "stale_revision");
    assert.deepEqual(await planIn(store), edited.plan);
  });

  it("keeps the revision of a newer copy of the same plan", async () => {
    const store = await storeWith(plan({ revision: 4 }));
    const newer = plan({ revision: 9 });
    const outcome = await importPlan(store, encodeSnapshot(newer), versionOf(plan({ revision: 4 })));
    assert.deepEqual(outcome, { ok: true, plan: newer });
  });

  it("reports a storage failure", async () => {
    assert.deepEqual(await importPlan(brokenStore, encodeSnapshot(plan()), null), failure);
  });
});

describe("exportPlan", () => {
  it("writes the saved plan as a file that imports to the same plan", async () => {
    const exported = await exportPlan(await storeWith(plan({ revision: 41 })));
    assert.deepEqual(exported, { ok: true, text: encodeSnapshot(plan({ revision: 41 })) });
    assert.ok(exported.ok);
    const elsewhere = createMemoryPlanStore();
    await importPlan(elsewhere, exported.text, null);
    assert.deepEqual(await planIn(elsewhere), plan({ revision: 41 }));
  });

  it("says when there is nothing to export", async () => {
    assert.deepEqual(await exportPlan(createMemoryPlanStore()), { ok: false, code: "nothing_saved" });
  });

  it("reports a storage failure", async () => {
    assert.deepEqual(await exportPlan(brokenStore), failure);
  });
});

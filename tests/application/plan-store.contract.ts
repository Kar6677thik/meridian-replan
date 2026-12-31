import assert from "node:assert/strict";
import { type RepairStore, versionOf } from "../../src/application/plan-store.ts";
import type { Plan } from "../../src/domain/plan.ts";
import { MAX_SNAPSHOT_CHARS } from "../../src/domain/snapshot.ts";
import { plan, resource, task } from "../support.ts";

/** Opens two handles, as two tabs would, on one storage that starts empty. */
export type OpenTwoTabs = () => Promise<readonly [RepairStore, RepairStore]>;

export interface ContractCase {
  readonly name: string;
  readonly run: (open: OpenTwoTabs) => Promise<void>;
}

/**
 * What every implementation of `RepairStore`, and so of `PlanStore`, must do. The cases belong to no test
 * runner: Node's runs them against the in-memory store, and the browser runner
 * runs this same list against IndexedDB.
 */
export const PLAN_STORE_CONTRACT: readonly ContractCase[] = [
  {
    name: "loads nothing from empty storage",
    async run(open) {
      const [store] = await open();
      assert.deepEqual(await store.load(), { ok: true, plan: null });
    },
  },
  {
    name: "restores the first save exactly, in every tab",
    async run(open) {
      const [store, other] = await open();
      assert.deepEqual(await store.save(detailedPlan(), null), { ok: true });
      assert.deepEqual(await store.load(), { ok: true, plan: detailedPlan() });
      assert.deepEqual(await other.load(), { ok: true, plan: detailedPlan() });
    },
  },
  {
    name: "replaces the stored plan when the base matches",
    async run(open) {
      const [store, other] = await open();
      await store.save(plan({ revision: 3 }), null);
      const next = plan({ revision: 4, deadline: 1095 });
      assert.deepEqual(await other.save(next, versionOf(plan({ revision: 3 }))), { ok: true });
      assert.deepEqual(await store.load(), { ok: true, plan: next });
    },
  },
  {
    name: "refuses any base that is not stored, names what is, and changes nothing",
    async run(open) {
      const [store] = await open();
      const current = plan({ revision: 4 });
      const stored = { planId: "demo", revision: 4 };
      await store.save(current, null);
      const bases = [
        null,
        { planId: "demo", revision: 3 },
        { planId: "demo", revision: 5 },
        { planId: "other", revision: 4 },
      ];
      for (const base of bases) {
        const outcome = await store.save(plan({ revision: 5, deadline: 1095 }), base);
        assert.deepEqual(outcome, { ok: false, code: "stale_revision", stored }, JSON.stringify(base));
        assert.deepEqual(await store.load(), { ok: true, plan: current });
      }
    },
  },
  {
    name: "refuses the second of two tabs that loaded the same revision",
    async run(open) {
      const [store, other] = await open();
      await store.save(plan({ revision: 3 }), null);
      const base = versionOf(plan({ revision: 3 }));
      const accepted = plan({ revision: 4, deadline: 1095 });
      assert.deepEqual(await store.save(accepted, base), { ok: true });
      assert.deepEqual(await other.save(plan({ revision: 4, deadline: 1080 }), base), {
        ok: false,
        code: "stale_revision",
        stored: { planId: "demo", revision: 4 },
      });
      assert.deepEqual(await other.load(), { ok: true, plan: accepted });
    },
  },
  {
    name: "refuses a base when nothing is stored",
    async run(open) {
      const [store] = await open();
      const outcome = await store.save(plan({ revision: 1 }), { planId: "demo", revision: 0 });
      assert.deepEqual(outcome, { ok: false, code: "stale_revision", stored: null });
      assert.deepEqual(await store.load(), { ok: true, plan: null });
    },
  },
  {
    name: "lets exactly one of two concurrent saves from the same base win",
    async run(open) {
      for (const start of [null, plan({ revision: 3 })]) {
        const [store, other] = await open();
        if (start !== null) await store.save(start, null);
        const base = start === null ? null : versionOf(start);
        const candidates = [plan({ revision: 4, deadline: 1091 }), plan({ revision: 4, deadline: 1092 })] as const;
        const outcomes = await Promise.all([store.save(candidates[0], base), other.save(candidates[1], base)]);
        const winner = outcomes.findIndex(({ ok }) => ok);
        assert.deepEqual(outcomes[winner], { ok: true });
        assert.deepEqual(outcomes[1 - winner], {
          ok: false,
          code: "stale_revision",
          stored: { planId: "demo", revision: 4 },
        });
        assert.deepEqual(await store.load(), { ok: true, plan: candidates[winner] });
      }
    },
  },
  {
    name: "shares no objects with its callers",
    async run(open) {
      const [store] = await open();
      const saved = detailedPlan();
      await store.save(saved, null);
      vandalize(saved);
      assert.notDeepEqual(saved, detailedPlan());
      const first = await store.load();
      assert.deepEqual(first, { ok: true, plan: detailedPlan() });
      vandalize(first);
      assert.deepEqual(await store.load(), { ok: true, plan: detailedPlan() });
    },
  },
  {
    name: "refuses a plan it could not read back, and keeps the one it has",
    async run(open) {
      const [store] = await open();
      const current = plan({ revision: 0 });
      await store.save(current, null);
      const unreadable = plan({ revision: 1, tasks: [task("t1", { title: "x".repeat(MAX_SNAPSHOT_CHARS) })] });
      const outcome = await store.save(unreadable, versionOf(current));
      assert.equal(!outcome.ok && outcome.code, "storage_failed");
      assert.deepEqual(await store.load(), { ok: true, plan: current });
    },
  },
  {
    name: "has nothing to go back to until a repair is saved",
    async run(open) {
      const [store, other] = await open();
      assert.deepEqual(await store.loadBeforeRepair(), { ok: true, plan: null });
      await store.save(plan({ revision: 3 }), null);
      await store.save(plan({ revision: 4 }), versionOf(plan({ revision: 3 })));
      assert.deepEqual(await other.loadBeforeRepair(), { ok: true, plan: null });
    },
  },
  {
    name: "remembers exactly what the last repair replaced, in every tab and through later edits",
    async run(open) {
      const [store, other] = await open();
      const saves = [detailedPlan(), { ...detailedPlan(), revision: 42 }, { ...detailedPlan(), revision: 43 }] as const;
      await store.save(saves[0], null);
      assert.deepEqual(await store.save(saves[1], versionOf(saves[0]), "remember"), { ok: true });
      assert.deepEqual(await other.loadBeforeRepair(), { ok: true, plan: saves[0] });
      await other.save(saves[2], versionOf(saves[1]));
      assert.deepEqual(await store.loadBeforeRepair(), { ok: true, plan: saves[0] });
      await store.save({ ...detailedPlan(), revision: 44 }, versionOf(saves[2]), "remember");
      assert.deepEqual(await store.loadBeforeRepair(), { ok: true, plan: saves[2] });
    },
  },
  {
    name: "forgets it when told to, and whenever another plan takes the place of this one",
    async run(open) {
      for (const next of [plan({ revision: 5 }), plan({ id: "other", revision: 0 })]) {
        const [store] = await open();
        await store.save(plan({ revision: 3 }), null);
        await store.save(plan({ revision: 4 }), versionOf(plan({ revision: 3 })), "remember");
        const undo = next.id === "demo" ? "forget" : "remember";
        assert.deepEqual(await store.save(next, versionOf(plan({ revision: 4 })), undo), { ok: true });
        assert.deepEqual(await store.loadBeforeRepair(), { ok: true, plan: null });
      }
    },
  },
  {
    name: "leaves what it remembers alone when a save is refused",
    async run(open) {
      const [store] = await open();
      await store.save(plan({ revision: 3 }), null);
      await store.save(plan({ revision: 4 }), versionOf(plan({ revision: 3 })), "remember");
      for (const undo of ["remember", "forget"] as const) {
        const outcome = await store.save(plan({ revision: 4 }), versionOf(plan({ revision: 3 })), undo);
        assert.equal(!outcome.ok && outcome.code, "stale_revision");
        assert.deepEqual(await store.loadBeforeRepair(), { ok: true, plan: plan({ revision: 3 }) });
      }
    },
  },
];

/** Uses every kind of field, so a store that drops one is caught. */
function detailedPlan(): Plan {
  return plan({
    revision: 41,
    resources: [resource("r1", { name: "舞台", blocked: [{ start: 1050, end: 1060 }] }), resource("r2")],
    tasks: [
      task("t1", { status: "pinned", assignment: { start: 1005, bundleId: "b1" } }),
      task("t2", {
        predecessorIds: ["t1"],
        mandatory: false,
        value: 8,
        bundles: [
          { id: "b1", resourceIds: ["r1"] },
          { id: "b2", resourceIds: ["r1", "r2"] },
        ],
      }),
    ],
  });
}

/** Overwrites every field at every depth and shortens every list, which only untyped code could do. */
function vandalize(target: unknown): void {
  if (typeof target !== "object" || target === null) return;
  for (const [key, value] of Object.entries(target)) {
    vandalize(value);
    if (typeof value !== "object") Reflect.set(target, key, "vandalized");
  }
  if (Array.isArray(target)) target.pop();
}

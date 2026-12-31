import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyRepair, previewUndo, undoRepair } from "../../src/application/apply-repair.ts";
import { type RepairStore, type StorageFailure, versionOf } from "../../src/application/plan-store.ts";
import { recordDelay } from "../../src/application/record-delay.ts";
import { compareDeadlines, previewRepairs, type RepairProposal } from "../../src/application/repair-preview.ts";
import { importPlan, saveEdit } from "../../src/application/saved-plan.ts";
import { checkSchedule } from "../../src/domain/check-schedule.ts";
import type { Plan, Task } from "../../src/domain/plan.ts";
import { scheduleOf } from "../../src/domain/proposal.ts";
import { encodeSnapshot } from "../../src/domain/snapshot.ts";
import { validatePlan } from "../../src/domain/validate.ts";
import { createMemoryPlanStore } from "../../src/storage/memory-plan-store.ts";
import { must } from "../oracle.ts";
import { randomPlan, STRATA } from "../random-plans.ts";
import { createDirectSearch } from "../repair-fakes.ts";
import { plan, seededRandom, task } from "../support.ts";

const at = (start: number, bundleId = "b1") => ({ start, bundleId });
const optional = (value: number) => ({ mandatory: false, value }) as const;

const storeWith = async (saved: Plan): Promise<RepairStore> => {
  const store = createMemoryPlanStore();
  assert.deepEqual(await store.save(saved, null), { ok: true });
  return store;
};
const planIn = async (store: RepairStore): Promise<Plan | null> => {
  const loaded = await store.load();
  assert.ok(loaded.ok);
  return loaded.plan;
};
const proposalsFor = async (candidate: Plan): Promise<readonly RepairProposal[]> => {
  const outcome = await previewRepairs(createDirectSearch(), candidate, 2000);
  assert.ok(outcome.ok);
  return outcome.proposals;
};
const change = (candidate: Plan, id: string, changes: Partial<Task>): Plan => ({
  ...candidate,
  tasks: candidate.tasks.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry)),
});

/** t1 runs until 1010; t2 follows it; t3 is an optional pin that has passed, so a repair leaves it out. */
const session = (): Plan =>
  plan({
    now: 1005,
    tasks: [
      task("t1", { status: "running", assignment: at(990) }),
      task("t2", { predecessorIds: ["t1"], assignment: at(1010) }),
      task("t3", {
        ...optional(5),
        status: "pinned",
        assignment: at(1004),
        bundles: [{ id: "b1", resourceIds: ["r2"] }],
      }),
    ],
  });

/** The session with t1 reported 15 minutes late, saved, and the best repair for it. */
async function lateSession(): Promise<{ store: RepairStore; late: Plan; proposal: RepairProposal }> {
  const store = await storeWith(session());
  const recorded = await recordDelay(store, session(), {
    now: 1006,
    late: [{ taskId: "t1", minutes: 15 }],
    releasedPinIds: [],
  });
  assert.ok(recorded.ok, JSON.stringify(recorded));
  const [proposal] = await proposalsFor(recorded.plan);
  return { store, late: recorded.plan, proposal: must(proposal) };
}

describe("recordDelay", () => {
  it("saves the facts as the next revision, before any repair", async () => {
    const { store, late } = await lateSession();
    assert.deepEqual([late.revision, late.now, late.tasks[0]?.durationMinutes], [4, 1006, 35]);
    assert.deepEqual(late.tasks.slice(1), session().tasks.slice(1));
    assert.deepEqual(await planIn(store), late);
  });

  it("saves nothing when the report is refused, or the plan is not the stored one", async () => {
    const store = await storeWith(session());
    const report = { now: 1000, late: [], releasedPinIds: [] };
    const refused = await recordDelay(store, session(), report);
    assert.equal(!refused.ok && refused.code, "invalid_report");
    const stale = await recordDelay(store, { ...session(), revision: 2 }, { ...report, now: 1006 });
    assert.equal(!stale.ok && stale.code, "stale_revision");
    assert.deepEqual(await planIn(store), session());
  });
});

describe("applyRepair", () => {
  it("saves the shown places as the next revision and remembers what they replaced", async () => {
    const { store, late, proposal } = await lateSession();
    const applied = await applyRepair(store, proposal, null);
    assert.ok(applied.ok, JSON.stringify(applied));
    assert.equal(applied.plan.revision, 5);
    assert.deepEqual(
      applied.plan.tasks.map(({ assignment, status }) => [assignment?.start ?? null, status]),
      [
        [990, "running"],
        [1025, "planned"],
        [null, "planned"],
      ],
    );
    assert.deepEqual(
      proposal.changes.map(({ taskId, kind, losesPin }) => [taskId, kind, losesPin]),
      [
        ["t2", "moved", false],
        ["t3", "left_out", true],
      ],
    );
    assert.deepEqual(await planIn(store), applied.plan);
    assert.deepEqual(await store.loadBeforeRepair(), { ok: true, plan: late });
  });

  it("rejects a proposal for an older revision or another plan, and writes nothing", async () => {
    const { store, late, proposal } = await lateSession();
    const edited = await saveEdit(store, change(late, "t2", { title: "Renamed in another tab" }));
    assert.ok(edited.ok);
    const stored = { planId: "demo", revision: 5 };
    assert.deepEqual(await applyRepair(store, proposal, null), { ok: false, code: "stale_revision", stored });
    assert.deepEqual(await planIn(store), edited.plan);
    assert.deepEqual(await store.loadBeforeRepair(), { ok: true, plan: null });

    const elsewhere = await storeWith({ ...late, id: "other" });
    const outcome = await applyRepair(elsewhere, proposal, null);
    assert.equal(!outcome.ok && outcome.code, "stale_revision");
  });

  it("applies one proposal once", async () => {
    const { store, proposal } = await lateSession();
    const outcomes = await Promise.all([applyRepair(store, proposal, null), applyRepair(store, proposal, null)]);
    assert.deepEqual(
      outcomes.map((outcome) => (outcome.ok ? "ok" : outcome.code)),
      ["ok", "stale_revision"],
    );
  });

  it("moves the deadline only with the organizer's consent to that deadline", async () => {
    const store = await storeWith(session());
    const compared = await compareDeadlines(createDirectSearch(), session());
    assert.ok(compared.ok);
    const [current, extended] = [must(compared.current.proposal), must(compared.extended.proposal)];
    for (const agreed of [null, 1090, 1100]) {
      const refusal = { ok: false, code: "deadline_not_confirmed", newDeadline: 1095 };
      assert.deepEqual(await applyRepair(store, extended, agreed), refusal);
    }
    assert.deepEqual(await applyRepair(store, current, 1095), {
      ok: false,
      code: "deadline_not_confirmed",
      newDeadline: null,
    });
    assert.deepEqual(await planIn(store), session());

    const applied = await applyRepair(store, extended, 1095);
    assert.ok(applied.ok && applied.plan.deadline === 1095);
    const undone = await undoRepair(store, applied.plan);
    assert.ok(undone.ok && undone.plan.deadline === 1090);
  });

  it("refuses a proposal that was changed after it was checked", async () => {
    const { store, late, proposal } = await lateSession();
    const schedule = proposal.schedule.map(({ taskId }) => ({ taskId, assignment: at(1030) }));
    const outcome = await applyRepair(store, { ...proposal, schedule }, null);
    assert.ok(!outcome.ok && outcome.code === "defective_suggestion" && outcome.violations.length > 0);
    assert.deepEqual(await planIn(store), late);
  });

  it("refuses to count past the last exact revision, and reports a storage failure", async () => {
    const last = plan({ revision: Number.MAX_SAFE_INTEGER });
    const [proposal] = await proposalsFor(last);
    const outcome = await applyRepair(await storeWith(last), must(proposal), null);
    assert.equal(!outcome.ok && outcome.code, "invalid_plan");

    const failure: StorageFailure = { ok: false, code: "storage_failed", message: "The disk is full." };
    const full: RepairStore = {
      load: async () => failure,
      loadBeforeRepair: async () => failure,
      save: async () => failure,
    };
    const [other] = await proposalsFor(plan());
    assert.deepEqual(await applyRepair(full, must(other), null), failure);
    assert.deepEqual(await undoRepair(full, plan()), failure);
  });
});

describe("undoRepair", () => {
  it("restores places, pins and omissions, and says what is wrong with them now", async () => {
    const { store, late, proposal } = await lateSession();
    const applied = await applyRepair(store, proposal, null);
    assert.ok(applied.ok);
    const undone = await undoRepair(store, applied.plan);
    assert.ok(undone.ok);
    assert.deepEqual(undone.plan, { ...late, revision: 6 });
    assert.deepEqual(await planIn(store), undone.plan);
    // The delay is still a fact, so the old places clash with it again.
    assert.deepEqual(
      undone.conflicts.map(({ code, taskId }) => [code, taskId]),
      [
        ["starts_before_predecessor_ends", "t2"],
        ["starts_before_now", "t3"],
        ["double_booked", "t2"],
      ],
    );
    assert.deepEqual(await undoRepair(store, undone.plan), { ok: false, code: "nothing_to_undo" });
  });

  it("keeps the time that passed and the work that was recorded since", async () => {
    const { store, proposal } = await lateSession();
    const applied = await applyRepair(store, proposal, null);
    assert.ok(applied.ok);
    const finished = change({ ...applied.plan, now: 1040 }, "t1", { status: "finished", durationMinutes: 33 });
    const worked = await saveEdit(store, change(finished, "t2", { status: "running", assignment: at(1026) }));
    assert.ok(worked.ok, JSON.stringify(worked));

    const undone = await undoRepair(store, worked.plan);
    assert.ok(undone.ok, JSON.stringify(undone));
    assert.equal(undone.plan.now, 1040);
    assert.deepEqual(undone.plan.tasks.slice(0, 2), worked.plan.tasks.slice(0, 2));
    // Only the choice comes back: the pin that the repair gave up.
    assert.deepEqual(undone.plan.tasks[2], session().tasks[2]);
  });

  it("refuses with diagnostics when an earlier pin and recorded work cannot both be true", async () => {
    const pinned = plan({
      tasks: [
        task("t1", { assignment: at(1000), durationMinutes: 80 }),
        task("t2", { ...optional(1), status: "pinned", assignment: at(1040) }),
      ],
    });
    const store = await storeWith(pinned);
    const [proposal] = await proposalsFor(pinned);
    const applied = await applyRepair(store, must(proposal), null);
    assert.ok(applied.ok && applied.plan.tasks[1]?.assignment === null, JSON.stringify(applied));
    const started = await saveEdit(store, change(applied.plan, "t1", { status: "running" }));
    assert.ok(started.ok);
    const outcome = await undoRepair(store, started.plan);
    assert.ok(!outcome.ok && outcome.code === "invalid_plan");
    assert.deepEqual(
      outcome.errors.map(({ code, taskId }) => [code, taskId]),
      [["fixed_overlap", "t2"]],
    );
    assert.deepEqual(await planIn(store), started.plan);
    assert.deepEqual(await store.loadBeforeRepair(), { ok: true, plan: pinned });
  });

  it("goes back one repair only, and not from an outdated tab", async () => {
    const { store, late, proposal } = await lateSession();
    assert.deepEqual(await undoRepair(store, late), { ok: false, code: "nothing_to_undo" });
    const applied = await applyRepair(store, proposal, null);
    assert.ok(applied.ok);
    const outdated = await undoRepair(store, late);
    assert.equal(!outdated.ok && outdated.code, "stale_revision");
    assert.deepEqual(await planIn(store), applied.plan);

    const [again] = await proposalsFor(applied.plan);
    const second = await applyRepair(store, must(again), null);
    assert.ok(second.ok);
    const undone = await undoRepair(store, second.plan);
    assert.ok(undone.ok);
    assert.deepEqual(undone.plan, { ...applied.plan, revision: applied.plan.revision + 2 });
  });

  it("has nothing to undo once another plan was imported", async () => {
    const { store, proposal } = await lateSession();
    const applied = await applyRepair(store, proposal, null);
    assert.ok(applied.ok);
    const other = plan({ id: "other", revision: 5 });
    assert.ok((await importPlan(store, encodeSnapshot(other), versionOf(applied.plan))).ok);
    assert.deepEqual(await undoRepair(store, other), { ok: false, code: "nothing_to_undo" });
  });
});

describe("previewUndo", () => {
  it("lists exactly what the undo then changes, choices made since the repair included, and saves nothing", async () => {
    const { store, proposal } = await lateSession();
    const applied = await applyRepair(store, proposal, null);
    assert.ok(applied.ok);
    const chosen = await saveEdit(store, change({ ...applied.plan, deadline: 1100 }, "t2", { status: "pinned" }));
    assert.ok(chosen.ok);

    const preview = await previewUndo(store, chosen.plan);
    assert.ok(preview.ok, JSON.stringify(preview));
    assert.deepEqual(preview.deadline, { from: 1100, to: 1090 });
    assert.deepEqual(preview.tasks, [
      { taskId: "t2", title: "Task t2", from: at(1025), to: at(1010), pin: "lost" },
      { taskId: "t3", title: "Task t3", from: null, to: at(1004), pin: "restored" },
    ]);
    assert.deepEqual(await planIn(store), chosen.plan);

    const undone = await undoRepair(store, chosen.plan);
    assert.ok(undone.ok);
    assert.deepEqual([undone.plan, undone.conflicts], [preview.plan, preview.conflicts]);
  });

  it("says when nothing but the revision would change, and when there is nothing to undo", async () => {
    const calm = plan({ tasks: [task("t1", { assignment: at(1000) })] });
    const store = await storeWith(calm);
    assert.deepEqual(await previewUndo(store, calm), { ok: false, code: "nothing_to_undo" });
    const [proposal] = await proposalsFor(calm);
    const applied = await applyRepair(store, must(proposal), null);
    assert.ok(applied.ok);
    const preview = await previewUndo(store, applied.plan);
    assert.ok(preview.ok);
    assert.deepEqual([preview.deadline, preview.tasks, preview.conflicts], [null, [], []]);
  });

  it("does not list a pin that was released with the delay, because the undo does not bring it back", async () => {
    const pinned = plan({
      now: 1005,
      tasks: [
        task("t1", { status: "running", assignment: at(990) }),
        task("t2", { status: "pinned", assignment: at(1010) }),
      ],
    });
    const store = await storeWith(pinned);
    const report = { now: 1005, late: [{ taskId: "t1", minutes: 10 }] };
    const blocked = await recordDelay(store, pinned, { ...report, releasedPinIds: [] });
    assert.equal(!blocked.ok && blocked.code, "pins_in_the_way");
    const recorded = await recordDelay(store, pinned, { ...report, releasedPinIds: ["t2"] });
    assert.ok(recorded.ok);
    const [proposal] = await proposalsFor(recorded.plan);
    const applied = await applyRepair(store, must(proposal), null);
    assert.ok(applied.ok);
    const preview = await previewUndo(store, applied.plan);
    assert.ok(preview.ok);
    assert.deepEqual(preview.tasks, [{ taskId: "t2", title: "Task t2", from: at(1020), to: at(1010), pin: null }]);
    assert.equal(preview.plan.tasks[1]?.status, "planned");
  });
});

describe("applying and undoing on random plans", () => {
  it("always leaves a valid plan that can be carried out, and undoing it at once restores every choice", async (t) => {
    const random = seededRandom(1717);
    const size = { maxTasks: 7, maxResources: 3, minHorizon: 30, maxHorizon: 80, maxDuration: 20 };
    const seen = { applied: 0, second: 0, extended: 0, conflicts: 0 };
    for (let round = 0; round < 240; round += 1) {
      const candidate = randomPlan(random, size, must(STRATA[round % STRATA.length]));
      const text = JSON.stringify(candidate);
      const compared = await compareDeadlines(createDirectSearch(), candidate, 500);
      assert.ok(compared.ok, text);
      const later = compared.extended.proposal;
      for (const proposal of [...(await proposalsFor(candidate)), ...(later === null ? [] : [later])]) {
        const store = await storeWith(candidate);
        const applied = await applyRepair(store, proposal, proposal.newDeadline);
        assert.ok(applied.ok, `${JSON.stringify(applied)} for ${text}`);
        assert.deepEqual(validatePlan(applied.plan), [], text);
        assert.deepEqual(scheduleOf(applied.plan), proposal.schedule, text);
        assert.deepEqual(checkSchedule(applied.plan, scheduleOf(applied.plan)).violations, [], text);
        seen.applied += 1;
        if (proposal.condition !== null) seen.second += 1;
        if (proposal.newDeadline !== null) seen.extended += 1;

        const undone = await undoRepair(store, applied.plan);
        assert.ok(undone.ok, text);
        assert.deepEqual(undone.plan, { ...candidate, revision: candidate.revision + 2 }, text);
        assert.deepEqual(undone.conflicts, checkSchedule(candidate, scheduleOf(candidate)).violations, text);
        if (undone.conflicts.length > 0) seen.conflicts += 1;
      }
    }
    t.diagnostic(JSON.stringify(seen));
    assert.ok(Math.min(...Object.values(seen)) > 40, JSON.stringify(seen));
  });
});

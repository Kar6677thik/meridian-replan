import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type Page, test } from "@playwright/test";
import { versionOf } from "../../src/application/plan-store.ts";
import type { Plan } from "../../src/domain/plan.ts";
import { repairPlan } from "../../src/domain/search.ts";
import { decodeSnapshot } from "../../src/domain/snapshot.ts";
import { busyPlan, crowdedPlan } from "../crowded-plan.ts";

function fixture(name: string): Plan {
  const decoded = decodeSnapshot(readFileSync(new URL(`../../fixtures/${name}.plan.json`, import.meta.url), "utf8"));
  assert.ok(decoded.ok);
  return decoded.plan;
}

/** What the same search gives in Node, without a worker. */
function expected(candidate: Plan, budget?: number) {
  const { paused: _, ...found } = repairPlan(candidate, budget);
  return found;
}

const search = (page: Page, candidate: Plan, budget: number) =>
  page.evaluate(
    async ([asked, limit]) => {
      const { createWorkerRepairSearch, startRepairWorker } = window.repair;
      return createWorkerRepairSearch(startRepairWorker, () => performance.now()).search(asked, limit);
    },
    [candidate, budget] as const,
  );

test.beforeEach(async ({ page }) => {
  await page.goto("/harness.html");
});

test("repairs the fixtures in a real worker", async ({ page }) => {
  for (const name of ["two-beat-one", "no-slack"]) {
    const outcome = await search(page, fixture(name), 50_000);
    assert.ok(outcome.ok, JSON.stringify(outcome));
    const { continuation, ...found } = outcome.repair;
    assert.deepEqual(found, expected(fixture(name)));
    assert.deepEqual([found.status, continuation], ["OPTIMAL", null]);
    if (name === "two-beat-one") assert.equal(found.objective?.keptValue, 16);
    assert.ok(outcome.elapsedMs > 0);
  }
  assert.equal(page.workers().length, 2);
});

test("stops a hard search when it is cancelled, and goes on with the next one", async ({ page }) => {
  const result = await page.evaluate(
    async ([hard, easy]) => {
      const { createWorkerRepairSearch, startRepairWorker } = window.repair;
      const replies: unknown[] = [];
      const client = createWorkerRepairSearch(
        (onMessage, onFailure) =>
          startRepairWorker((data) => {
            replies.push(data);
            onMessage(data);
          }, onFailure),
        () => performance.now(),
      );
      // The worker is running for certain once it has answered something.
      await client.search(easy, 100);
      // At this budget the search would run for many minutes, far longer than the test may take.
      const running = client.search(hard, 1_000_000_000);
      client.cancel();
      const cancelled = await running;
      const next = await client.search(easy, 100);
      return { cancelled, next, replies: replies.length };
    },
    [crowdedPlan(), busyPlan()] as const,
  );
  assert.deepEqual(result.cancelled, { ok: false, code: "cancelled" });
  assert.ok(result.next.ok);
  // One reply for each easy search, and none for the cancelled one.
  assert.equal(result.replies, 2);
  assert.equal(page.workers().length, 1);
});

test("ignores a reply that arrives after a newer request", async ({ page }) => {
  const [first, second] = await page.evaluate(
    async ([older, newer]) => {
      const { createWorkerRepairSearch, startRepairWorker } = window.repair;
      let held: unknown;
      const client = createWorkerRepairSearch(
        (onMessage, onFailure) =>
          startRepairWorker((data) => {
            // Holds the first reply back until the second one is here, and then delivers it first.
            if (held === undefined) {
              held = data;
              arrived();
              return;
            }
            onMessage(held);
            onMessage(data);
          }, onFailure),
        () => performance.now(),
      );
      let arrived = () => {};
      const firstReply = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const outdated = client.search(older, 50_000);
      await firstReply;
      return Promise.all([outdated, client.search(newer, 50_000)]);
    },
    [fixture("two-beat-one"), fixture("no-slack")] as const,
  );
  assert.deepEqual(first, { ok: false, code: "cancelled" });
  assert.ok(second?.ok);
  assert.deepEqual(second.repair.schedule, expected(fixture("no-slack")).schedule);
});

test("reaches the same answer in pieces as with one large budget", async ({ page }) => {
  const [pieces, whole] = await page.evaluate(async (candidate) => {
    const { createWorkerRepairSearch, startRepairWorker } = window.repair;
    const client = createWorkerRepairSearch(startRepairWorker, () => 0);
    let outcome = await client.search(candidate, 400);
    let rounds = 1;
    while (outcome.ok && outcome.repair.continuation !== null) {
      outcome = await client.resume(outcome.repair.continuation, 400);
      rounds += 1;
    }
    return [{ outcome, rounds }, await client.search(candidate, 50_000)] as const;
  }, busyPlan());
  assert.ok(pieces.rounds > 2 && whole.ok && whole.repair.status === "OPTIMAL");
  assert.deepEqual(pieces.outcome, whole);
});

test("names a worker that cannot be loaded, and leaves the saved plan alone", async ({ page }) => {
  await page.route("**/*repair-worker*", (route) => route.abort());
  const outcome = await page.evaluate(async (candidate) => {
    const { createWorkerRepairSearch, previewRepairs, startRepairWorker } = window.repair;
    const store = window.createIndexedDbPlanStore(indexedDB);
    await store.save(candidate, null);
    const preview = await previewRepairs(
      createWorkerRepairSearch(startRepairWorker, () => 0),
      candidate,
    );
    return { preview, stored: await store.load() };
  }, fixture("no-slack"));
  assert.ok(!outcome.preview.ok && outcome.preview.code === "worker_failed", JSON.stringify(outcome.preview));
  assert.deepEqual(outcome.stored, { ok: true, plan: fixture("no-slack") });
});

test("applies a proposal once, and undoes it after a reload", async ({ page }) => {
  const saved = fixture("no-slack");
  const applied = await page.evaluate(async (candidate) => {
    const { applyRepair, createWorkerRepairSearch, previewRepairs, startRepairWorker } = window.repair;
    const store = window.createIndexedDbPlanStore(indexedDB);
    await store.save(candidate, null);
    const preview = await previewRepairs(
      createWorkerRepairSearch(startRepairWorker, () => 0),
      candidate,
    );
    const [proposal] = preview.ok ? preview.proposals : [];
    return proposal === undefined ? null : applyRepair(store, proposal, null);
  }, saved);
  assert.ok(applied?.ok, JSON.stringify(applied));
  assert.deepEqual(
    applied.plan.tasks.map(({ assignment }) => assignment?.start),
    [985, 1030, 1010, 1010],
  );

  await page.reload();
  const undone = await page.evaluate(async () => {
    const store = window.createIndexedDbPlanStore(indexedDB);
    const loaded = await store.load();
    return loaded.ok && loaded.plan !== null ? window.repair.undoRepair(store, loaded.plan) : null;
  });
  assert.ok(undone?.ok, JSON.stringify(undone));
  assert.deepEqual(undone.plan, { ...saved, revision: saved.revision + 2 });
});

test("rejects a proposal once a second tab has saved, and changes nothing", async ({ page, context }) => {
  const saved = fixture("no-slack");
  await page.evaluate((candidate) => window.createIndexedDbPlanStore(indexedDB).save(candidate, null), saved);
  const proposal = await page.evaluate(async (candidate) => {
    const { createWorkerRepairSearch, previewRepairs, startRepairWorker } = window.repair;
    const preview = await previewRepairs(
      createWorkerRepairSearch(startRepairWorker, () => 0),
      candidate,
    );
    return preview.ok ? preview.proposals[0] : undefined;
  }, saved);
  assert.ok(proposal !== undefined);

  const other = await context.newPage();
  await other.goto("/harness.html");
  const edited: Plan = { ...saved, revision: saved.revision + 1, now: saved.now + 1 };
  const accepted = await other.evaluate(([next, base]) => window.createIndexedDbPlanStore(indexedDB).save(next, base), [
    edited,
    versionOf(saved),
  ] as const);
  assert.deepEqual(accepted, { ok: true });

  const [outcome, loaded, before] = await page.evaluate(async (chosen) => {
    const store = window.createIndexedDbPlanStore(indexedDB);
    const applied = await window.repair.applyRepair(store, chosen, null);
    return [applied, await store.load(), await store.loadBeforeRepair()] as const;
  }, proposal);
  assert.deepEqual(outcome, { ok: false, code: "stale_revision", stored: versionOf(edited) });
  assert.deepEqual(loaded, { ok: true, plan: edited });
  assert.deepEqual(before, { ok: true, plan: null });
});

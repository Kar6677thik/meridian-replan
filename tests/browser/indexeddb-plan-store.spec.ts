import assert from "node:assert/strict";
import { type BrowserContext, test as base, type Page } from "@playwright/test";
import { type RepairStore, versionOf } from "../../src/application/plan-store.ts";
import { type OpenTwoTabs, PLAN_STORE_CONTRACT } from "../application/plan-store.contract.ts";
import { plan, task } from "../support.ts";

const HARNESS = "/harness.html";

/** A handle on the store inside a page: every call runs there, against that page's IndexedDB. */
const storeIn = (page: Page): RepairStore => ({
  load: () => page.evaluate(() => window.createIndexedDbPlanStore(indexedDB).load()),
  loadBeforeRepair: () => page.evaluate(() => window.createIndexedDbPlanStore(indexedDB).loadBeforeRepair()),
  save: (saved, replaced, effect) =>
    page.evaluate(([next, from, undo]) => window.createIndexedDbPlanStore(indexedDB).save(next, from, undo), [
      saved,
      replaced,
      effect,
    ] as const),
});

async function openPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(HARNESS);
  return page;
}

const test = base.extend<{ openTwoTabs: OpenTwoTabs }>({
  openTwoTabs: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      // A new context has empty storage, and its pages share one origin, as tabs do.
      const context = await browser.newContext();
      contexts.push(context);
      return [storeIn(await openPage(context)), storeIn(await openPage(context))];
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

test.describe("the IndexedDB plan store", () => {
  for (const { name, run } of PLAN_STORE_CONTRACT) test(name, ({ openTwoTabs }) => run(openTwoTabs));
});

test.describe("the IndexedDB plan store, in ways the in-memory one cannot fail", () => {
  test("lets one save win when two tabs send many at once", async ({ openTwoTabs }) => {
    const tabs = await openTwoTabs();
    let current = plan({ revision: 0 });
    assert.deepEqual(await tabs[0].save(current, null), { ok: true });
    for (let round = 1; round <= 5; round += 1) {
      const candidates = Array.from({ length: 20 }, (_, index) => plan({ revision: round, now: 1000 + index }));
      const from = versionOf(current);
      const outcomes = await Promise.all(
        candidates.map((candidate, index) => tabs[index % 2 === 0 ? 0 : 1].save(candidate, from)),
      );
      const [winner, ...others] = candidates.filter((_, index) => outcomes[index]?.ok);
      assert.ok(winner !== undefined && others.length === 0, JSON.stringify(outcomes));
      assert.deepEqual(await tabs[1].load(), { ok: true, plan: winner });
      current = winner;
    }
  });

  test("shares no objects with callers in the same page", async ({ context }) => {
    // The contract case for this crosses a process boundary here, which copies everything anyway.
    const page = await openPage(context);
    const titles = await page.evaluate(async (saved) => {
      const store = window.createIndexedDbPlanStore(indexedDB);
      const titleOf = async () => {
        const loaded = await store.load();
        return loaded.ok && loaded.plan !== null ? loaded.plan.tasks[0] : undefined;
      };
      const saving = store.save(saved, null);
      for (const held of saved.tasks) Reflect.set(held, "title", "changed after the save");
      await saving;
      const first = await titleOf();
      const before = first?.title;
      if (first !== undefined) Reflect.set(first, "title", "changed after the load");
      return [before, (await titleOf())?.title];
    }, plan());
    // The change lands while the save is still waiting for the database, and must not reach it.
    assert.deepEqual(titles, ["Task t1", "Task t1"]);
  });

  test("reports a full disk and keeps the plan it has", async ({ context }) => {
    const page = await openPage(context);
    const store = storeIn(page);
    const devtools = await context.newCDPSession(page);
    const origin = new URL(page.url()).origin;
    // Room for the first plan only. Set before it, because the browser remembers how much space it last found.
    await devtools.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 100_000 });
    assert.deepEqual(await store.save(plan({ revision: 0 }), null), { ok: true });
    const large = plan({ revision: 1, tasks: [task("t1", { title: "x".repeat(200_000) })] });
    const outcome = await store.save(large, versionOf(plan({ revision: 0 })));
    assert.ok(!outcome.ok && outcome.code === "storage_failed", JSON.stringify(outcome));
    assert.match(outcome.message, /QuotaExceededError/);
    assert.deepEqual(await store.load(), { ok: true, plan: plan({ revision: 0 }) });
  });

  test("reports a transaction that is aborted after the write", async ({ context }) => {
    const page = await openPage(context);
    const store = storeIn(page);
    await store.save(plan({ revision: 0 }), null);
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...parameters) {
        const request = put.apply(this, parameters);
        request.addEventListener("success", () => this.transaction.abort());
        return request;
      };
    });
    const outcome = await store.save(plan({ revision: 1 }), versionOf(plan({ revision: 0 })));
    assert.ok(!outcome.ok && outcome.code === "storage_failed", JSON.stringify(outcome));
    assert.match(outcome.message, /AbortError/);
    assert.deepEqual(await store.load(), { ok: true, plan: plan({ revision: 0 }) });
  });

  test("reports an upgrade that another tab blocks, and does not hold the database afterwards", async ({ context }) => {
    const [older, newer] = [await openPage(context), await openPage(context)];
    const held = await older.evaluateHandle(
      () =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("meridian", 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        }),
    );
    // A later release would open version 2 in the same way.
    const outcome = await newer.evaluate(() =>
      window.createIndexedDbPlanStore({ open: (name) => indexedDB.open(name, 2) }).load(),
    );
    assert.ok(!outcome.ok, JSON.stringify(outcome));
    assert.match(outcome.message, /BlockedError/);

    await held.evaluate((database) => database.close());
    assert.equal(await newer.evaluate(deleteDatabase), "deleted");
  });

  test("holds no connection once a call is done, so an idle tab blocks nothing", async ({ context }) => {
    const [idle, other] = [await openPage(context), await openPage(context)];
    await storeIn(idle).save(plan(), null);
    await storeIn(idle).load();
    assert.equal(await other.evaluate(deleteDatabase), "deleted");
    assert.deepEqual(await storeIn(idle).load(), { ok: true, plan: null });
  });

  test("reports a database that a newer release has upgraded", async ({ context }) => {
    const page = await openPage(context);
    await page.evaluate(() => window.createIndexedDbPlanStore({ open: (name) => indexedDB.open(name, 2) }).load());
    const outcome = await storeIn(page).load();
    assert.ok(!outcome.ok, JSON.stringify(outcome));
    assert.match(outcome.message, /VersionError/);
  });

  test("reports storage that the browser denies", async ({ context }) => {
    const page = await context.newPage();
    // A sandboxed document has no origin of its own, so the browser refuses it any storage.
    await page.route("**/*", async (route) => {
      const response = await route.fetch();
      const headers = {
        ...response.headers(),
        "access-control-allow-origin": "*",
        "content-security-policy": "sandbox allow-scripts",
      };
      await route.fulfill({ response, headers });
    });
    await page.goto(HARNESS);
    for (const outcome of [await storeIn(page).load(), await storeIn(page).save(plan(), null)]) {
      assert.ok(!outcome.ok && outcome.code === "storage_failed", JSON.stringify(outcome));
      assert.match(outcome.message, /SecurityError/);
    }
  });

  test("neither loads nor overwrites a record it cannot read", async ({ context }) => {
    const page = await openPage(context);
    const store = storeIn(page);
    await store.load();
    const newerFormat = JSON.stringify({ format: "meridian-plan", schemaVersion: 2, plan: {} });
    for (const record of [newerFormat, 7]) {
      await page.evaluate(accessRecord, { write: record });
      for (const outcome of [await store.load(), await store.save(plan(), null)]) {
        assert.ok(!outcome.ok && outcome.code === "storage_failed", JSON.stringify(outcome));
        assert.match(outcome.message, /cannot be read/);
      }
      assert.deepEqual(await page.evaluate(accessRecord, {}), record);
    }
  });
});

/** Runs in the page. Deleting has to wait for every open connection, so "blocked" means that one is left. */
function deleteDatabase(): Promise<string> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase("meridian");
    request.onsuccess = () => resolve("deleted");
    request.onblocked = () => resolve("blocked");
    request.onerror = () => resolve("failed");
  });
}

/** Runs in the page: reads the raw record, after writing one if asked. */
function accessRecord({ write }: { readonly write?: unknown }): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("meridian", 1);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      const transaction = database.transaction("plans", "readwrite");
      const records = transaction.objectStore("plans");
      if (write !== undefined) records.put(write, "current");
      const reading = records.get("current");
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => {
        database.close();
        resolve(reading.result);
      };
    };
  });
}

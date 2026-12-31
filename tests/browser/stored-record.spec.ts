import assert from "node:assert/strict";
import { type Page, test } from "@playwright/test";
import { type RecordStore, STORED_RECORD_CONTRACT } from "../application/stored-record.contract.ts";
import { writeRecord } from "./write-record.ts";

const HARNESS = "/harness.html";

/** A handle on the store inside a page: every call runs there, against that page's IndexedDB. */
const storeIn = (page: Page): RecordStore => ({
  load: () => page.evaluate(() => window.createIndexedDbPlanStore(indexedDB).load()),
  save: (saved, replaced) =>
    page.evaluate(([next, from]) => window.createIndexedDbPlanStore(indexedDB).save(next, from), [
      saved,
      replaced,
    ] as const),
  inspect: () => page.evaluate(() => window.createIndexedDbPlanStore(indexedDB).inspect()),
  discard: (record) => page.evaluate((agreed) => window.createIndexedDbPlanStore(indexedDB).discard(agreed), record),
});

test.describe("the IndexedDB plan store, holding a record it cannot read", () => {
  for (const { name, run } of STORED_RECORD_CONTRACT) {
    test(name, async ({ browser }) => {
      await run(async (record) => {
        const context = await browser.newContext();
        const [page, other] = [await context.newPage(), await context.newPage()];
        await page.goto(HARNESS);
        await other.goto(HARNESS);
        await storeIn(page).load();
        if (record !== null) await writeRecord(page, record);
        return [storeIn(page), storeIn(other)];
      });
    });
  }

  test("shows and discards a record that is not text", async ({ page }) => {
    await page.goto(HARNESS);
    const store = storeIn(page);
    await store.load();
    await writeRecord(page, 7);
    assert.deepEqual(await store.inspect(), { ok: true, record: { text: null } });
    assert.deepEqual(await store.discard({ text: "7" }), { ok: false, code: "record_changed" });
    assert.deepEqual(await store.discard({ text: null }), { ok: true });
    assert.deepEqual(await store.load(), { ok: true, plan: null });
  });
});

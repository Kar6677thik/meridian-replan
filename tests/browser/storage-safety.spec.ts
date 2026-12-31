import { expect, type Page, test } from "@playwright/test";
import { encodeSnapshot } from "../../src/domain/snapshot.ts";
import { plan } from "../support.ts";
import { dialog, download, importText, revision } from "./organizer.ts";
import { writeRecord } from "./write-record.ts";

// What the application does when the browser's storage is damaged, full, emptied or unprotected.

const NEWER = JSON.stringify({ format: "meridian-plan", schemaVersion: 2, plan: { id: "friday", revision: 7 } });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const unsaved = (page: Page) => page.getByRole("region", { name: "This plan is only in this tab" });

const storedRecord = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<unknown>((resolve, reject) => {
        const opening = indexedDB.open("meridian");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const database = opening.result;
          const reading = database.transaction("plans").objectStore("plans").get("current");
          reading.onsuccess = () => {
            database.close();
            resolve(reading.result);
          };
        };
      }),
  );

async function openWithRecord(page: Page, record: unknown): Promise<void> {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
  await writeRecord(page, record);
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("The saved plan could not be loaded. It was not changed.");
}

test("discards an unreadable plan only after naming it and getting consent", async ({ page }) => {
  await openWithRecord(page, NEWER);
  expect(await download(page, "Download what is stored")).toEqual({
    name: "meridian-unreadable-plan.txt",
    text: NEWER,
  });

  await button(page, "Discard saved plan…").click();
  await expect(dialog(page)).toContainText("This deletes plan friday, revision 7, in file format 2,");
  expect(await storedRecord(page)).toBe(NEWER);
  await button(page, "Keep it").click();
  await expect(dialog(page)).toHaveCount(0);
  await button(page, "Discard saved plan…").click();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await button(page, "Try again").click();
  expect(await storedRecord(page)).toBe(NEWER);

  await button(page, "Discard saved plan…").click();
  await button(page, "Discard it").click();
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
  expect(await storedRecord(page)).toBeUndefined();
  await importText(page, encodeSnapshot(plan({ revision: 41 })));
  await expect(revision(page)).toHaveText("41");
});

test("offers no download for a record that is not text", async ({ page }) => {
  await openWithRecord(page, 7);
  await expect(button(page, "Download what is stored")).toHaveCount(0);
  await button(page, "Discard saved plan…").click();
  await expect(dialog(page)).toContainText("This deletes a record that is not text.");
  await button(page, "Discard it").click();
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
});

test("does not discard a plan that another tab saved during the question", async ({ page }) => {
  await openWithRecord(page, "damaged");
  await button(page, "Discard saved plan…").click();
  const readable = encodeSnapshot(plan({ revision: 41 }));
  await writeRecord(page, readable);
  await button(page, "Discard it").click();
  await expect(revision(page)).toHaveText("41");
  expect(await storedRecord(page)).toBe(readable);
});

test("offers nothing to discard when storage itself fails", async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("Denied by the test.", "SecurityError");
    };
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Denied by the test.");
  await expect(button(page, "Try again")).toBeVisible();
  await expect(button(page, "Discard saved plan…")).toHaveCount(0);
});

test("offers the plan as a file when the disk is full, until it is saved", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);

  const devtools = await context.newCDPSession(page);
  const { origin } = new URL(page.url());
  await devtools.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 1 });
  const late = encodeSnapshot(plan({ id: "late", revision: 5 }));
  await importText(page, late);
  await expect(page.getByRole("alert")).toContainText("The plan is NOT saved.");
  await expect(unsaved(page)).toContainText("Plan late, revision 5, with 2 tasks, is not saved.");
  await expect(unsaved(page)).toContainText("QuotaExceededError");
  expect(await download(page, "Download the unsaved plan")).toEqual({ name: "meridian-plan.json", text: late });

  await devtools.send("Storage.overrideQuotaForOrigin", { origin });
  await importText(page, late);
  await expect(revision(page)).toHaveText("5");
  await expect(unsaved(page)).toHaveCount(0);
});

test("keeps the saved plan on screen and offers the new one as a file when a write fails", async ({ page }) => {
  await page.goto("/");
  await importText(page, encodeSnapshot(plan({ id: "kept", revision: 1 })));
  await expect(revision(page)).toHaveText("1");
  // A disk that fills up during the write shows in the same way: the transaction is aborted.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...parameters) {
      const request = put.apply(this, parameters);
      this.transaction.abort();
      return request;
    };
  });
  const late = encodeSnapshot(plan({ id: "late", revision: 5 }));
  await importText(page, late);
  await button(page, "Replace it").click();
  await expect(unsaved(page)).toContainText("Plan late, revision 5, with 2 tasks, is not saved.");
  await expect(revision(page)).toHaveText("1");
  expect((await download(page, "Download the unsaved plan")).text).toBe(late);
});

test("keeps the plan and offers it as a file when the browser has emptied its storage", async ({ page }) => {
  await page.goto("/");
  const saved = encodeSnapshot(plan({ revision: 41 }));
  await importText(page, saved);
  await expect(revision(page)).toHaveText("41");
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        indexedDB.deleteDatabase("meridian").onsuccess = resolve;
      }),
  );
  await button(page, "Export plan").click();
  await expect(unsaved(page)).toContainText("The browser no longer has the saved plan.");
  await expect(revision(page)).toHaveText("41");
  expect((await download(page, "Download the unsaved plan")).text).toBe(saved);
});

for (const [granted, words] of [
  [true, "The browser agreed to keep the saved plan"],
  [false, "The browser may delete the saved plan"],
] as const) {
  test(`asks for lasting storage after the first save, and says when it is ${granted ? "granted" : "refused"}`, async ({
    page,
  }) => {
    await page.addInitScript((answer) => {
      let asked = 0;
      StorageManager.prototype.persisted = async () => false;
      StorageManager.prototype.persist = async () => {
        asked += 1;
        document.documentElement.dataset.asked = String(asked);
        return answer;
      };
    }, granted);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
    const asked = () => page.evaluate(() => document.documentElement.dataset.asked ?? "0");
    expect(await asked()).toBe("0");
    await importText(page, encodeSnapshot(plan({ revision: 1 })));
    await expect(page.getByRole("contentinfo")).toContainText(words);
    await importText(page, encodeSnapshot(plan({ revision: 2 })));
    await button(page, "Replace it").click();
    await expect(revision(page)).toHaveText("2");
    expect(await asked()).toBe("1");
  });
}

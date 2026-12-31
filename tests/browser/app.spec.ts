import { expect, test } from "@playwright/test";
import { encodeSnapshot } from "../../src/domain/snapshot.ts";
import { plan, task } from "../support.ts";
import {
  alert,
  dialog,
  exportText,
  importText,
  openApp,
  press,
  ROWS,
  revision,
  savePasted,
  TITLES,
} from "./organizer.ts";

// Every test here drives the production build, as an organizer would.

test("pastes the hackathon plan, saves it and restores the exact revision after a reload", async ({
  page,
  baseURL,
}) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await page.goto("/");
  await savePasted(page, ROWS);
  await expect(revision(page)).toHaveText("0");
  await expect(page.getByRole("listitem").locator("strong")).toHaveText(TITLES);
  const saved = await exportText(page);

  await page.reload();
  await expect(revision(page)).toHaveText("0");
  await expect(page.getByRole("listitem").locator("strong")).toHaveText(TITLES);
  expect(await exportText(page)).toBe(saved);

  const remote = requested.filter((url) => !url.startsWith(`${baseURL}/`) && !/^(?:data|blob):/.test(url));
  expect(remote).toEqual([]);
});

test("imports an exported plan into a fresh browser unchanged", async ({ page, browser }) => {
  await page.goto("/");
  await savePasted(page, ROWS);
  const exported = await exportText(page);

  const elsewhere = await browser.newContext();
  const fresh = await openApp(elsewhere);
  await expect(fresh.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
  await importText(fresh, exported);
  await expect(revision(fresh)).toHaveText("0");
  expect(await exportText(fresh)).toBe(exported);
  await fresh.reload();
  expect(await exportText(fresh)).toBe(exported);
  await elsewhere.close();
});

test("refuses files it cannot read and leaves the saved plan alone", async ({ page }) => {
  await page.goto("/");
  await savePasted(page, ROWS);
  const saved = await exportText(page);
  const refused = [
    [saved.replace('"schemaVersion": 1', '"schemaVersion": 2'), "schema version 2"],
    ["title | minutes", "not a JSON file"],
    [encodeSnapshot(plan({ deadline: 0 })), "The deadline has already passed."],
    [" ".repeat(2_000_000), "at most 262144 characters"],
  ] as const;
  for (const [text, reason] of refused) {
    await importText(page, text);
    await expect(alert(page)).toContainText("The file was refused. Nothing was changed.");
    await expect(alert(page)).toContainText(reason);
    await expect(dialog(page)).toHaveCount(0);
    // Emptied, so that choosing the corrected file under the same name counts as a change.
    await expect(page.getByLabel("Import a plan file")).toHaveValue("");
    expect(await exportText(page)).toBe(saved);
  }
  await page.reload();
  expect(await exportText(page)).toBe(saved);
});

test("shows every bad line, saves nothing and keeps the rows for fixing", async ({ page }) => {
  await page.goto("/");
  const rows = "Fix login | ten | Maya\nRehearse | 15";
  await savePasted(page, rows);
  await expect(alert(page).getByRole("listitem")).toHaveText([/^Line 1: Minutes must be/, /^Line 2: Expected/]);
  await expect(page.getByLabel("Tasks")).toHaveValue(rows);
  await savePasted(page, "x".repeat(20_001));
  await expect(alert(page).getByRole("listitem")).toHaveText([/^Pasted text holds at most 20000 characters/]);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
});

test("counts the deadline from the current time, past midnight if need be", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 26, 23, 50));
  await page.goto("/");
  await page.getByLabel("Minutes until the deadline").fill("45");
  await savePasted(page, ROWS);
  const times = page.locator("dt", { hasText: /Planned at|Deadline/ }).locator("+ dd");
  await expect(times).toHaveText(["23:50", "00:35 (day 2)"]);
});

test("saves once when the button is clicked twice", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Tasks").fill(ROWS);
  await page.getByRole("button", { name: "Save plan" }).dblclick();
  await expect(revision(page)).toHaveText("0");
  // A second save would find the first one and open the replacement dialog over the page.
  await exportText(page);
  await expect(dialog(page)).toHaveCount(0);
});

test("replaces a saved plan only after naming it and getting consent", async ({ page }) => {
  await page.goto("/");
  await importText(page, encodeSnapshot(plan({ id: "first", revision: 41 })));
  await expect(revision(page)).toHaveText("41");
  const first = await exportText(page);
  const second = encodeSnapshot(plan({ id: "second", revision: 7 }));

  await importText(page, second);
  await expect(dialog(page)).toContainText("Plan first, revision 41, will be lost.");
  await press(page, "Keep the saved plan");
  await expect(dialog(page)).toHaveCount(0);
  expect(await exportText(page)).toBe(first);

  await importText(page, second);
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await exportText(page)).toBe(first);

  await importText(page, second);
  await press(page, "Replace it");
  await expect(revision(page)).toHaveText("7");
  await page.reload();
  expect(await exportText(page)).toBe(second);
});

test("does not let a second, stale tab overwrite the plan that the first one saved", async ({ context }) => {
  const [first, second] = [await openApp(context), await openApp(context)];
  await expect(second.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
  await savePasted(first, ROWS);
  const saved = await exportText(first);

  await savePasted(second, "Something else | 5 | Lena");
  await expect(dialog(second)).toContainText("revision 0, will be lost.");
  expect(await exportText(first)).toBe(saved);
  await press(second, "Keep the saved plan");
  await expect(second.getByRole("listitem").locator("strong")).toHaveText(TITLES);
  expect(await exportText(second)).toBe(saved);
});

test("asks again when the plan changes while the organizer decides", async ({ context }) => {
  const [first, second] = [await openApp(context), await openApp(context)];
  await importText(first, encodeSnapshot(plan({ id: "agreed", revision: 1 })));
  await expect(revision(first)).toHaveText("1");
  await importText(second, encodeSnapshot(plan({ id: "late", revision: 5 })));
  await expect(dialog(second)).toContainText("Plan agreed, revision 1, will be lost.");

  await importText(first, encodeSnapshot(plan({ id: "agreed", revision: 2 })));
  await press(first, "Replace it");
  await expect(revision(first)).toHaveText("2");
  await press(second, "Replace it");
  await expect(dialog(second)).toContainText("Plan agreed, revision 2, will be lost.");
});

test("shows pasted and imported text as text, inside the screen", async ({ page }) => {
  const markup = `<img src=x onerror="document.title='run'"><b>${"wide".repeat(60)}</b>`;
  await page.goto("/");
  await savePasted(page, `${markup} | 5 | <i>Maya</i>`);
  await expect(page.getByRole("listitem").locator("strong")).toHaveText([markup]);
  await importText(page, encodeSnapshot(plan({ id: markup, tasks: [task("t1", { title: markup })] })));
  await press(page, "Replace it");
  await expect(revision(page)).toHaveText("3");
  await expect(page.locator("main :is(img, b, i)")).toHaveCount(0);
  await expect(page).toHaveTitle("Meridian");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("says plainly that a plan is not saved when the disk is full, and keeps the rows", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
  const devtools = await context.newCDPSession(page);
  await devtools.send("Storage.overrideQuotaForOrigin", { origin: new URL(page.url()).origin, quotaSize: 1 });
  await savePasted(page, ROWS);
  await expect(alert(page)).toContainText("The plan is NOT saved.");
  await expect(page.getByLabel("Tasks")).toHaveValue(ROWS);

  await devtools.send("Storage.overrideQuotaForOrigin", { origin: new URL(page.url()).origin });
  await press(page, "Save plan");
  await expect(revision(page)).toHaveText("0");
  await expect(alert(page)).toHaveCount(0);
});

test("offers another try when the saved plan cannot be loaded", async ({ page }) => {
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    let attempts = 0;
    IDBFactory.prototype.open = function (...parameters) {
      attempts += 1;
      // Strict mode is off in the production build, so the first load is one attempt.
      if (attempts === 1) throw new DOMException("Denied by the test.", "SecurityError");
      return open.apply(this, parameters);
    };
  });
  await page.goto("/");
  await expect(alert(page)).toContainText("The saved plan could not be loaded.");
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toHaveCount(0);
  await press(page, "Try again");
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();
});

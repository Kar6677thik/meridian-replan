import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { type BrowserContext, expect, type Locator, type Page } from "@playwright/test";

// What an organizer sees and does on the production build.

export const ROWS = readFileSync(new URL("../../fixtures/hackathon.txt", import.meta.url), "utf8");
export const TITLES = ROWS.trimEnd()
  .split("\n")
  .map((row) => row.split("|")[0]?.trim() ?? "");

/** More tab stops than the page has before anything a test looks for. */
const MAX_TABS = 200;

export const revision = (page: Page) => page.locator("dt", { hasText: "Revision" }).locator("+ dd");
export const alert = (page: Page) => page.getByRole("alert");
export const dialog = (page: Page) => page.getByRole("dialog");
export const status = (page: Page) => page.getByRole("region", { name: "Saving" }).getByRole("status");
export const timeline = (page: Page) => page.getByRole("region", { name: "Timeline" });
export const editor = (page: Page) => page.getByRole("region", { name: /^Edit “/ });
export const savedPlan = (page: Page) => page.getByRole("region", { name: "Saved plan" });
export const repairPanel = (page: Page) => page.getByRole("region", { name: "Repair", exact: true });
/** What the panel announces about its search. */
export const repairStatus = (page: Page) => repairPanel(page).getByRole("status");
/** One result, by the heading of its card. */
export const card = (page: Page, name: string | RegExp) => repairPanel(page).getByRole("region", { name });
/** Blocks of a suggestion on the timeline. They are no buttons, because there is nothing to edit yet. */
export const ghosts = (page: Page) => timeline(page).locator(".ghost");
export const decisions = (page: Page) =>
  page.getByRole("region", { name: "Next decisions" }).getByRole("listitem").getByRole("button");

/** The block of a task, by the start of its name. */
export const block = (page: Page, title: string) =>
  timeline(page).getByRole("button", { name: new RegExp(`^${title}, `) });

/** Switches to the tab first, as a person would: a click waits for frames, which a tab in the background rarely draws. */
export async function press(page: Page, button: string): Promise<void> {
  await page.bringToFront();
  await page.getByRole("button", { name: button, exact: true }).click();
}

export async function savePasted(page: Page, rows: string): Promise<void> {
  await page.getByLabel("Tasks").fill(rows);
  await press(page, "Save plan");
}

export async function importText(page: Page, text: string): Promise<void> {
  await page
    .getByLabel("Import a plan file")
    .setInputFiles({ name: "plan.json", mimeType: "application/json", buffer: Buffer.from(text) });
}

/** Presses a button that offers a file, and returns its name and text. */
export async function download(page: Page, button: string): Promise<{ readonly name: string; readonly text: string }> {
  const downloading = page.waitForEvent("download");
  await press(page, button);
  const file = await downloading;
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
}

/** The exported file holds every field of the stored plan, so equal files mean equal plans. */
export async function exportText(page: Page): Promise<string> {
  const { name, text } = await download(page, "Export plan");
  expect(name).toBe("meridian-plan.json");
  return text;
}

export async function openApp(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto("/");
  return page;
}

/** Reaches an element with the Tab key alone. */
export async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  for (let tabs = 0; tabs < MAX_TABS; tabs += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${MAX_TABS} tab stops did not lead to ${target}`);
}

export async function pressTimes(page: Page, key: string, times: number): Promise<void> {
  for (let count = 0; count < times; count += 1) await page.keyboard.press(key);
}

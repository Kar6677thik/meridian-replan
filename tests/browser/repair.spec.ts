import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import type { Plan, Task } from "../../src/domain/plan.ts";
import { decodeSnapshot, encodeSnapshot } from "../../src/domain/snapshot.ts";
import { crowdedPlan } from "../crowded-plan.ts";
import { plan, resource, task } from "../support.ts";
import {
  alert,
  block,
  card,
  decisions,
  dialog,
  editor,
  exportText,
  ghosts,
  importText,
  openApp,
  press,
  ROWS,
  repairPanel,
  repairStatus,
  revision,
  savedPlan,
  savePasted,
  status,
  tabTo,
  timeline,
} from "./organizer.ts";

// Late work, repairs, five more minutes and undo, on the production build with its real worker.

const at = (start: number) => ({ start, bundleId: "b1" });
const optional = (value: number) => ({ mandatory: false, value }) as const;
const maya = resource("r1", { name: "Maya" });
const BUDGET_WORDS = /ran out of search budget|best found so far/i;

const fixture = (name: string): string =>
  readFileSync(new URL(`../../fixtures/${name}.plan.json`, import.meta.url), "utf8");

async function openPlan(page: Page, candidate: Plan): Promise<void> {
  await page.goto("/");
  await importText(page, encodeSnapshot(candidate));
  await expect(revision(page)).toHaveText(String(candidate.revision));
}

async function openFixture(page: Page, name: string): Promise<void> {
  await page.goto("/");
  await importText(page, fixture(name));
  await expect(savedPlan(page)).toContainText(name);
}

async function storedPlan(page: Page): Promise<Plan> {
  const decoded = decodeSnapshot(await exportText(page));
  if (!decoded.ok) throw new Error("The exported plan cannot be read.");
  return decoded.plan;
}

const steps = (page: Page) => repairPanel(page).getByLabel("Steps per search");

/** Login runs until 17:00. After it, Maya has room for one of two optional tasks, or for both with five more minutes. */
const tight = (changes: Partial<Plan> = {}): Plan =>
  plan({
    deadline: 1055,
    resources: [maya],
    tasks: [
      task("t1", { title: "Fix login", status: "running", assignment: at(1000) }),
      task("t2", { ...optional(8), title: "Print stickers", assignment: at(1020) }),
      task("t3", { ...optional(5), title: "Print badges", assignment: at(1030) }),
    ],
    ...changes,
  });

test("reports a delay on the pasted hackathon plan, compares two repairs, applies one and undoes it", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2026, 11, 26, 16, 30));
  await page.goto("/");
  await page.getByLabel("Minutes until the deadline").fill("105");
  await savePasted(page, `${ROWS}Print badges | 20 | Maya\nTeam photo | 20 | Maya\n`);
  await expect(revision(page)).toHaveText("0");
  for (const [title, start] of [
    ["Polish results page", "16:55"],
    ["Record backup video", "17:25"],
    ["Write submission", "16:45"],
    ["Rehearse pitch", "17:45"],
    ["Print badges", "17:25"],
    ["Team photo", "17:45"],
  ] as const) {
    await block(page, title).click();
    await editor(page).getByLabel("Start", { exact: true }).fill(start);
  }
  for (const [title, worth] of [
    ["Print badges", "5"],
    ["Team photo", "4"],
  ] as const) {
    await block(page, title).click();
    await editor(page).getByLabel("May be left out").check();
    await editor(page).getByLabel("Worth").fill(worth);
  }
  for (const title of ["Fix login", "Seed demo data"]) {
    await block(page, title).click();
    await press(page, "It is running");
  }
  await expect(decisions(page)).toHaveCount(0);
  // Repairs start from the saved plan, so nothing is offered over unsaved edits.
  await expect(repairPanel(page).getByRole("button")).toHaveCount(0);
  await expect(repairPanel(page)).toContainText("Save or discard your changes first.");
  await press(page, "Save changes");
  await expect(revision(page)).toHaveText("1");
  const before = await storedPlan(page);

  await page.clock.setFixedTime(new Date(2026, 11, 26, 16, 40));
  await press(page, "We are late");
  await expect(repairPanel(page).getByLabel("It is now")).toHaveValue("16:40");
  await repairPanel(page).getByLabel("“Fix login” is late").check();
  await expect(repairPanel(page).getByLabel("Minutes late for “Fix login”")).toHaveValue("15");
  await press(page, "Record it and look for a repair");
  // The delay is a revision of its own, before anybody accepts anything.
  await expect(status(page)).toHaveText("Recorded as fact. Saved as revision 2.");
  await expect(repairStatus(page)).toHaveText(
    'Two repairs found. Repair 1: Proven best. Repair 2: Proven best that keeps "Team photo". Nothing is saved until you apply one.',
  );
  const late = await storedPlan(page);
  expect(late).toEqual({
    ...before,
    revision: 2,
    now: 1000,
    tasks: before.tasks.map((entry) => (entry.title === "Fix login" ? { ...entry, durationMinutes: 40 } : entry)),
  });

  const first = card(page, "Repair 1");
  await expect(first.locator("dd")).toHaveText(["5 of 9", "4, by 60 minutes in total", "18:15"]);
  const [changes, omissions] = [first.getByRole("list").first(), first.getByRole("list").last()];
  await expect(changes.getByRole("listitem")).toHaveText([
    /^Polish results pageNow: 16:55 to 17:25 on MayaThen: 17:10 to 17:40 on Maya.*because it waits for "Fix login"\.$/,
    /^Record backup videoNow: 17:25 to 17:45 on LenaThen: 17:40 to 18:00 on Lena/,
    /^Rehearse pitchNow: 17:45 to 18:00 on Main stageThen: 18:00 to 18:15 on Main stage/,
    /^Print badgesNow: 17:25 to 17:45 on MayaThen: 17:40 to 18:00 on Maya/,
  ]);
  await expect(omissions.getByRole("listitem")).toHaveText([
    /^Team photo, worth 4Loses its time, 17:45 to 18:05 on Maya\./,
  ]);
  const second = card(page, "Repair 2");
  await expect(second.locator("dd").first()).toHaveText("4 of 9");
  await expect(second).toContainText("Print badges, worth 5");

  // Nobody can take a suggestion for a commitment.
  await expect(ghosts(page)).toHaveCount(4);
  await expect(ghosts(page).first()).toHaveCSS("border-left-style", "dotted");
  await expect(ghosts(page).first()).toContainText("17:10 · suggested");
  await expect(block(page, "Polish results page")).toHaveAccessibleName("Polish results page, 16:55 to 17:25 on Maya");
  await expect(timeline(page)).toContainText("Dotted blocks show repair 1. They are a suggestion and not saved.");
  await expect(timeline(page)).toContainText("It would leave out “Team photo”.");
  await press(page, "Show repair 2 on the timeline");
  await expect(timeline(page)).toContainText("It would leave out “Print badges”.");
  await expect(ghosts(page)).toHaveCount(3);

  await press(page, "Apply repair 1");
  await expect(status(page)).toHaveText("Repair applied. Saved as revision 3.");
  await expect(page.getByRole("region", { name: "Saving" })).toBeFocused();
  await expect(ghosts(page)).toHaveCount(0);
  const applied = await exportText(page);
  await page.reload();
  await expect(revision(page)).toHaveText("3");
  expect(await exportText(page)).toBe(applied);
  await expect(block(page, "Polish results page")).toHaveAccessibleName("Polish results page, 17:10 to 17:40 on Maya");
  await expect(block(page, "Team photo")).toHaveAccessibleName("Team photo, no time yet");

  // Time goes on and work is recorded. An undo must not touch either.
  await page.clock.setFixedTime(new Date(2026, 11, 26, 16, 46));
  await press(page, "Use the clock");
  await block(page, "Seed demo data").click();
  await editor(page).getByLabel("Really ended at").fill("16:44");
  await press(page, "It is finished");
  await block(page, "Print badges").click();
  await press(page, "Pin");
  await expect(status(page)).toContainText("pinned. Not saved yet.");
  await press(page, "Save changes");
  await expect(revision(page)).toHaveText("4");
  await page.reload();

  await press(page, "Undo the last repair…");
  await expect(dialog(page)).toContainText("It also replaces what you chose after it.");
  await expect(dialog(page).getByRole("list").first().getByRole("listitem")).toHaveText([
    '"Polish results page" goes back to 16:55 to 17:25 on Maya. Its time now is 17:10 to 17:40 on Maya.',
    '"Record backup video" goes back to 17:25 to 17:45 on Lena. Its time now is 17:40 to 18:00 on Lena.',
    '"Rehearse pitch" goes back to 17:45 to 18:00 on Main stage. Its time now is 18:00 to 18:15 on Main stage.',
    '"Print badges" goes back to 17:25 to 17:45 on Maya. Its time now is 17:40 to 18:00 on Maya. The pin that you set since then is lost.',
    '"Team photo" gets its earlier time back: 17:45 to 18:05 on Maya.',
  ]);
  await expect(dialog(page)).toContainText("The current time, 16:46, and the 2 tasks recorded as started stay");
  await press(page, "Keep the plan as it is");
  await expect(dialog(page)).toHaveCount(0);
  await expect(revision(page)).toHaveText("4");
  await press(page, "Undo the last repair…");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect((await storedPlan(page)).revision).toBe(4);

  await press(page, "Undo the last repair…");
  await press(page, "Undo the repair");
  await expect(revision(page)).toHaveText("5");
  await expect(status(page)).toContainText("Repair undone. Saved as revision 5. The earlier places have");
  const undone = await storedPlan(page);
  expect(undone).toEqual({
    ...late,
    revision: 5,
    now: 1006,
    tasks: late.tasks.map((entry) =>
      entry.title === "Seed demo data" ? { ...entry, status: "finished", durationMinutes: 14 } : entry,
    ),
  });
  await expect(page.getByRole("button", { name: "Undo the last repair…" })).toHaveCount(0);
  await expect(decisions(page).first()).toHaveText(/^Find a repair for \d+ problems below/);
});

test("the demo in the README works as it is written", async ({ page }) => {
  await openFixture(page, "running-late");
  // The file is one that the application itself would write.
  expect(await exportText(page)).toBe(fixture("running-late"));
  const before = await storedPlan(page);
  await press(page, "We are late");
  await repairPanel(page).getByLabel("It is now").fill("16:40");
  await repairPanel(page).getByLabel("“Fix login” is late").check();
  await expect(repairPanel(page).getByLabel("Minutes late for “Fix login”")).toHaveValue("15");
  await press(page, "Record it and look for a repair");
  await expect(card(page, "Repair 1")).toContainText("Team photo, worth 4");
  await expect(card(page, "Repair 2")).toContainText("Print badges, worth 5");
  await expect(revision(page)).toHaveText("2");
  const late = await storedPlan(page);

  await press(page, "Compare with five more minutes");
  await expect(repairPanel(page).getByText("Both sides are proven.")).toBeVisible();
  await expect(repairPanel(page).getByRole("list", { name: "What five more minutes buy" })).toContainText(
    '4 more optional value: 9 instead of 5.Keeps "Team photo", which the earlier deadline leaves out.',
  );
  await press(page, "Apply with deadline 18:20…");
  await press(page, "Move the deadline to 18:20 and apply");
  await expect(revision(page)).toHaveText("3");
  expect((await storedPlan(page)).deadline).toBe(before.deadline + 5);
  await page.reload();
  await expect(revision(page)).toHaveText("3");
  await press(page, "Undo the last repair…");
  await expect(dialog(page)).toContainText("The deadline goes back from 18:20 to 18:15.");
  await press(page, "Undo the repair");
  await expect(revision(page)).toHaveText("4");
  expect(await storedPlan(page)).toEqual({ ...late, revision: 4 });
});
test("keeps 16 instead of 10 on one stage, and calls that proven", async ({ page }) => {
  await openFixture(page, "two-beat-one");
  await press(page, "Find a repair");
  const best = card(page, "Repair 1");
  await expect(best.locator(".claim")).toHaveText("Proven best");
  await expect(best.locator("dd").first()).toHaveText("16 of 26");
  await expect(best).toContainText("Full product video, worth 10");
  await expect(card(page, "Repair 2").locator(".claim")).toHaveText('Proven best that keeps "Full product video"');
  await expect(repairPanel(page).getByRole("button", { name: /^Search longer/ })).toHaveCount(0);
  await expect(repairPanel(page)).toContainText(/Steps searched\d+ of at most 50000, for the best repairTime taken/);
  await press(page, "Apply repair 1");
  await expect(revision(page)).toHaveText("1");
  expect((await storedPlan(page)).tasks.map(({ assignment }) => assignment !== null)).toEqual([false, true, true]);
});

test("moves an apparently unrelated task when there is no slack, and says why, with the keyboard alone", async ({
  page,
}) => {
  await openFixture(page, "no-slack");
  const offer = decisions(page).first();
  await expect(offer).toHaveText(/^Find a repair for \d+ problems? below/);
  await tabTo(page, offer);
  await page.keyboard.press("Enter");
  await expect(repairPanel(page).getByRole("group", { name: "Search for a repair" })).toBeFocused();
  await expect(card(page, "Repair 1").getByRole("listitem").filter({ hasText: "Sound check" })).toHaveText(
    'Sound checkNow: 17:20 to 17:40 on Main stageThen: 16:50 to 17:10 on Main stage"Sound check" starts 30 minutes earlier because "Record demo" now needs the same resource at that time.',
  );
  const apply = page.getByRole("button", { name: "Apply repair 1" });
  await tabTo(page, apply);
  await expect(apply).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(revision(page)).toHaveText("5");
  await expect(page.getByRole("region", { name: "Saving" })).toBeFocused();
  await tabTo(page, page.getByRole("button", { name: "Undo the last repair…" }));
  await page.keyboard.press("Enter");
  // The harmless answer has the focus.
  await expect(page.getByRole("button", { name: "Keep the plan as it is" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(revision(page)).toHaveText("6");
});

test("compares five more minutes, provisionally at first, and moves the deadline only after consent", async ({
  page,
}) => {
  await openPlan(page, tight());
  await steps(page).fill("1");
  await press(page, "Compare with five more minutes");
  const [saved, later] = [card(page, "Deadline 17:35, as saved"), card(page, "Deadline 17:40, five minutes more")];
  await expect(saved).toBeVisible();
  await expect(later).toBeVisible();
  await expect(repairPanel(page).getByText("Provisional.", { exact: true })).toBeVisible();
  await expect(repairStatus(page)).toContainText("The comparison is provisional.");
  await expect(repairPanel(page)).toContainText(BUDGET_WORDS);

  await steps(page).fill("50000");
  await press(page, "Search longer, 50000 more steps");
  await expect(repairPanel(page).getByText("Both sides are proven.")).toBeVisible();
  await expect(repairPanel(page).getByText("Provisional.", { exact: true })).toHaveCount(0);
  await expect(repairPanel(page).getByRole("button", { name: /^Search longer/ })).toHaveCount(0);
  await expect(saved.locator(".claim")).toHaveText("Proven best");
  await expect(later.locator(".claim")).toHaveText("Proven best");
  await expect(repairPanel(page).getByRole("list", { name: "What five more minutes buy" })).toHaveText(
    /^5 more optional value: 13 instead of 8\.Keeps "Print badges", which the earlier deadline leaves out\./,
  );
  await expect(timeline(page)).toContainText("Suggested deadline 17:40");
  await expect(timeline(page)).toContainText("It needs the deadline to move to 17:40.");

  await press(page, "Apply with deadline 17:40…");
  await expect(dialog(page)).toContainText("The saved deadline is 17:35.");
  await press(page, "Keep 17:35");
  await expect(dialog(page)).toHaveCount(0);
  expect(await storedPlan(page)).toEqual(tight());

  await press(page, "Apply with deadline 17:40…");
  await press(page, "Move the deadline to 17:40 and apply");
  await expect(status(page)).toHaveText("Repair applied. The deadline is now 17:40. Saved as revision 4.");
  expect(await storedPlan(page)).toMatchObject({ revision: 4, deadline: 1060 });

  await press(page, "Undo the last repair…");
  await expect(dialog(page)).toContainText("The deadline goes back from 17:40 to 17:35.");
  await press(page, "Undo the repair");
  await expect(revision(page)).toHaveText("5");
  expect(await storedPlan(page)).toEqual(tight({ revision: 5 }));
});

test("applies the side with the saved deadline without a question about it", async ({ page }) => {
  await openPlan(page, tight());
  await press(page, "Compare with five more minutes");
  await press(page, "Apply with deadline 17:35");
  await expect(status(page)).toHaveText("Repair applied. Saved as revision 4.");
  expect((await storedPlan(page)).deadline).toBe(1055);
});

test("never calls a plan impossible because the steps ran out, and proves it when it may go on", async ({ page }) => {
  // Leaving the first task in place cuts the free time into pieces too short for the second, and that is what is
  // tried first. So one step finds nothing, although the two fit one after the other.
  await openPlan(
    page,
    plan({
      deadline: 1060,
      resources: [maya],
      tasks: [
        task("t1", { title: "Print badges", assignment: at(1010) }),
        task("t2", { title: "Fix login", durationMinutes: 40, assignment: at(1000) }),
      ],
    }),
  );
  await steps(page).fill("1");
  await press(page, "Find a repair");
  await expect(repairStatus(page)).toHaveText(
    "There is no repair to show. Ran out of search budget before finding any plan.",
  );
  await expect(card(page, "No repair")).toContainText("One may still exist, so the search can continue.");
  await expect(repairPanel(page)).not.toContainText(/impossible|no legal plan/i);
  await expect(ghosts(page)).toHaveCount(0);

  await steps(page).fill("2000");
  await press(page, "Search longer, 2000 more steps");
  await expect(card(page, "Repair 1").locator(".claim")).toHaveText("Proven best");
  await expect(card(page, "Repair 1")).toContainText("Then: 17:20 to 17:40 on Maya");
  await expect(repairPanel(page)).toContainText(/of at most 2001, for the best repair/);
  await expect(repairPanel(page).getByRole("button", { name: /^Search longer/ })).toHaveCount(0);
});

test("calls a plan impossible when that is proven, and names the cause", async ({ page }) => {
  await openPlan(page, plan({ deadline: 1030, resources: [maya], tasks: [task("t1"), task("t2")] }));
  await press(page, "Find a repair");
  await expect(card(page, "No repair").locator(".claim")).toHaveText("Proven impossible");
  await expect(card(page, "No repair")).toContainText("does not fit before the deadline");
  await expect(repairPanel(page).getByRole("button", { name: /^Apply|^Search longer/ })).toHaveCount(0);
});

test("refuses a step limit that is no whole number, and searches nothing with it", async ({ page }) => {
  await openPlan(page, tight());
  await steps(page).fill("0");
  await expect(steps(page)).toHaveAccessibleDescription("Enter a whole number from 1 to 10000000.");
  await press(page, "Find a repair");
  await expect(steps(page)).toBeFocused();
  await expect(status(page)).toHaveText("Nothing was saved. Correct the marked field first.");
  await expect(repairStatus(page)).toHaveText("");
});

test("a cancelled search leaves no suggestion, not even the one it went on from", async ({ page }) => {
  await openPlan(page, crowdedPlan());
  await steps(page).fill("50");
  await press(page, "Find a repair");
  await expect(card(page, "Repair 1").locator(".claim")).toHaveText("Best found so far, not proven");
  await expect(repairPanel(page)).not.toContainText("Proven best");
  await expect(ghosts(page)).not.toHaveCount(0);

  await steps(page).fill("10000000");
  await press(page, "Search longer, 10000000 more steps");
  await expect(page.getByRole("progressbar", { name: "Searching" })).toBeVisible();
  await expect(card(page, /./)).toHaveCount(0);
  await press(page, "Cancel");
  await expect(repairStatus(page)).toHaveText("The search was cancelled. There is no suggestion.");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(card(page, /./)).toHaveCount(0);
  await expect(ghosts(page)).toHaveCount(0);
  await expect(repairPanel(page).getByRole("group", { name: "Search for a repair" })).toBeFocused();

  // The next search is not affected, and the plan is as it was.
  await steps(page).fill("50");
  await press(page, "Find a repair");
  await expect(card(page, "Repair 1")).toBeVisible();
  expect(await storedPlan(page)).toEqual(crowdedPlan());
});

test("an edit ends the search and the suggestion, and taking it back does not bring them back", async ({ page }) => {
  await openPlan(page, tight());
  await press(page, "Find a repair");
  await expect(card(page, "Repair 1")).toBeVisible();
  await block(page, "Print badges").click();
  await press(page, "5 minutes later");
  await expect(repairPanel(page)).toContainText("Save or discard your changes first.");
  await expect(ghosts(page)).toHaveCount(0);
  await press(page, "5 minutes earlier");
  await expect(page.getByText("No unsaved changes. Revision 3 is saved.")).toBeVisible();
  await expect(repairStatus(page)).toHaveText("");
  await expect(card(page, /./)).toHaveCount(0);
});

test("refuses a repair that another tab has made outdated, and works out a new one on request", async ({ context }) => {
  const first = await openApp(context);
  await openPlan(first, tight());
  const second = await openApp(context);
  await expect(revision(second)).toHaveText("3");
  await press(first, "Find a repair");
  await expect(card(first, "Repair 1")).toBeVisible();

  await second.bringToFront();
  await block(second, "Print badges").click();
  await press(second, "5 minutes later");
  await press(second, "Save changes");
  await expect(revision(second)).toHaveText("4");
  const stored = await exportText(second);

  await press(first, "Apply repair 1");
  await expect(alert(first)).toContainText("The repair was not applied, because the plan was changed elsewhere");
  await expect(alert(first)).toContainText("Revision 4 of plan demo is saved now.");
  await expect(card(first, /./)).toHaveCount(0);
  expect(await exportText(second)).toBe(stored);
  await expect(second.getByRole("button", { name: "Undo the last repair…" })).toHaveCount(0);

  await press(first, "Load the saved plan and look for a new repair");
  await expect(alert(first)).toHaveCount(0);
  await expect(revision(first)).toHaveText("4");
  await expect(card(first, "Repair 1")).toContainText("Print badges, worth 5");
  await press(first, "Apply repair 1");
  await expect(revision(first)).toHaveText("5");

  // Now the second tab is the outdated one, and it must not record a delay over the repair.
  await press(second, "We are late");
  await press(second, "Record it and look for a repair");
  await expect(alert(second)).toContainText("The delay was not recorded, because the plan was changed elsewhere");
  await press(second, "Load the saved plan");
  await expect(revision(second)).toHaveText("5");
});

test("does not undo over a plan that another tab has changed since", async ({ context }) => {
  const first = await openApp(context);
  await openPlan(first, tight());
  await press(first, "Find a repair");
  await press(first, "Apply repair 1");
  await expect(revision(first)).toHaveText("4");
  const second = await openApp(context);
  await block(second, "Print badges").click();
  await press(second, "Remove this task");
  await press(second, "Save changes");
  await expect(revision(second)).toHaveText("5");
  const stored = await exportText(second);

  await press(first, "Undo the last repair…");
  await press(first, "Undo the repair");
  await expect(alert(first)).toContainText("Nothing was undone, because the plan was changed elsewhere");
  expect(await exportText(second)).toBe(stored);
});

test("names each pin in the way of late work, and releases them one by one", async ({ page }) => {
  const pinned = (id: string, title: string, start: number): Task =>
    task(id, { title, status: "pinned", assignment: at(start) });
  await openPlan(
    page,
    plan({
      deadline: 1120,
      resources: [maya],
      tasks: [
        task("t1", { title: "Fix login", status: "running", assignment: at(990) }),
        pinned("t2", "Rehearse pitch", 1010),
        pinned("t3", "Meet the judges", 1030),
        pinned("t4", "Ceremony", 1100),
      ],
    }),
  );
  await press(page, "We are late");
  // The only running task is the one that is late.
  await expect(repairPanel(page).getByLabel("“Fix login” is late")).toBeChecked();
  await repairPanel(page).getByLabel("Minutes late for “Fix login”").fill("25");
  await press(page, "Record it and look for a repair");

  const inTheWay = repairPanel(page).getByRole("group", { name: "Pins in the way" });
  await expect(inTheWay).toBeFocused();
  await expect(inTheWay.getByRole("listitem")).toHaveText([
    '"Rehearse pitch" is pinned to a time when "Fix login" still needs "Maya".',
    '"Meet the judges" is pinned to a time when "Fix login" still needs "Maya".',
  ]);
  await expect(revision(page)).toHaveText("3");
  await press(page, "Release the pin on “Rehearse pitch” and continue");
  await expect(inTheWay.getByRole("listitem")).toHaveCount(1);
  await expect(revision(page)).toHaveText("3");
  await press(page, "Release the pin on “Meet the judges” and continue");
  await expect(status(page)).toHaveText("Recorded as fact. Saved as revision 4.");
  expect((await storedPlan(page)).tasks.map((entry) => entry.status)).toEqual([
    "running",
    "planned",
    "planned",
    "pinned",
  ]);

  await press(page, "Apply repair 1");
  await expect(revision(page)).toHaveText("5");
  await press(page, "Undo the last repair…");
  await expect(dialog(page)).toContainText(
    'You released the pin on "Rehearse pitch", "Meet the judges" while reporting the delay. It does not come back.',
  );
  await press(page, "Undo the repair");
  await expect(revision(page)).toHaveText("6");
  expect((await storedPlan(page)).tasks.map((entry) => entry.status)).toEqual([
    "running",
    "planned",
    "planned",
    "pinned",
  ]);
});

test("shows every refusal of a report next to its field, and records nothing", async ({ page }) => {
  await openPlan(page, tight());
  await press(page, "We are late");
  const now = repairPanel(page).getByLabel("It is now");
  const minutes = repairPanel(page).getByLabel("Minutes late for “Fix login”");
  for (const [time, late, field, words] of [
    ["", "15", now, "Say what time it is now."],
    ["16:30", "15", now, "The reported time is earlier than the plan's current time."],
    ["17:36", "60", now, "The deadline has passed. Move the deadline before you plan on."],
    ["16:40", "0", minutes, /can be late by a whole number of minutes from 1 to 240\.$/],
    ["17:10", "5", minutes, /^"Fix login" should be over by now\. .* at least 6 more minutes late\.$/],
  ] as const) {
    await now.fill(time);
    await minutes.fill(late);
    await press(page, "Record it and look for a repair");
    await expect(field).toBeFocused();
    await expect(field).toHaveAccessibleDescription(words);
  }
  expect(await storedPlan(page)).toEqual(tight());

  await now.fill("16:40");
  await repairPanel(page).getByLabel("“Fix login” is late").uncheck();
  await press(page, "Record it and look for a repair");
  await expect(now).toHaveAccessibleDescription(/^The report changes nothing/);
  await now.fill("16:41");
  await press(page, "Record it and look for a repair");
  await expect(status(page)).toHaveText("Recorded as fact. Saved as revision 4.");
  expect(await storedPlan(page)).toEqual(tight({ revision: 4, now: 1001 }));
});

test("offers to release a pin that has passed, because no repair can keep it", async ({ page }) => {
  const pinned = task("t1", { title: "Meet the judges", status: "pinned", assignment: at(995) });
  await openPlan(page, plan({ resources: [maya], tasks: [pinned] }));
  await expect(decisions(page)).toHaveText([
    "Find a repair for 1 problem below, or decide one by one.",
    /^"Meet the judges" is pinned to a time that has passed\./,
  ]);
  await decisions(page).first().click();
  await expect(card(page, "No repair").locator(".claim")).toHaveText("Proven impossible");
  await press(page, "Release the pin on “Meet the judges” and search again");
  await expect(card(page, "Repair 1")).toContainText("Then: 16:40 to 17:00 on Maya");
  expect(await storedPlan(page)).toMatchObject({ revision: 4, tasks: [{ status: "planned", assignment: at(995) }] });
});

test("says why a repair can no longer be undone when recorded work contradicts it", async ({ page }) => {
  await openPlan(
    page,
    plan({
      resources: [maya],
      tasks: [
        task("t1", { title: "Fix login", durationMinutes: 80, assignment: at(1000) }),
        task("t2", { ...optional(1), title: "Team photo", status: "pinned", assignment: at(1040) }),
      ],
    }),
  );
  await press(page, "Find a repair");
  await press(page, "Apply repair 1");
  await expect(revision(page)).toHaveText("4");
  await block(page, "Fix login").click();
  await press(page, "It is running");
  await press(page, "Save changes");
  await expect(revision(page)).toHaveText("5");
  await expect(repairPanel(page)).toContainText("The last repair can no longer be undone");
  await expect(page.getByRole("button", { name: "Undo the last repair…" })).toHaveCount(0);
});

test("takes back a start only after a question, because work that ran is a fact", async ({ page }) => {
  await openPlan(page, tight());
  await block(page, "Fix login").click();
  await press(page, "It has not started after all…");
  await expect(dialog(page)).toContainText("“Fix login” is recorded: 16:40 to 17:00 on Maya, running.");
  await press(page, "Keep the record");
  await expect(block(page, "Fix login")).toHaveAccessibleName("Fix login, 16:40 to 17:00 on Maya, running");
  await press(page, "It has not started after all…");
  await press(page, "Take the record back");
  await expect(block(page, "Fix login")).toHaveAccessibleName("Fix login, no time yet, not saved");
  await expect(revision(page)).toHaveText("3");
});

for (const [name, breakWorkers] of [
  ["has no workers", () => Reflect.deleteProperty(window, "Worker")],
  [
    "refuses to start one",
    () => {
      window.Worker = class {
        constructor() {
          throw new DOMException("Denied by the test.", "SecurityError");
        }
      } as unknown as typeof Worker;
    },
  ],
] as const) {
  test(`plans, records delays and saves when the browser ${name}, and says that repairs are not available`, async ({
    page,
  }) => {
    await page.addInitScript(breakWorkers);
    await openPlan(page, tight());
    await press(page, "Find a repair");
    await expect(repairStatus(page)).toHaveText(/^Repairs are not available, because the search could not run\./);
    await expect(card(page, /./)).toHaveCount(0);
    await press(page, "Compare with five more minutes");
    await expect(repairStatus(page)).toContainText("The saved plan is unchanged.");

    await press(page, "We are late");
    await press(page, "Record it and look for a repair");
    await expect(status(page)).toHaveText("Recorded as fact. Saved as revision 4.");
    await expect(repairStatus(page)).toHaveText(/^Repairs are not available/);
    await block(page, "Print badges").click();
    await press(page, "Take its time away");
    await press(page, "Save changes");
    await expect(revision(page)).toHaveText("5");
  });
}

/** A worker that puts every task at the same minute and calls that the best plan. It answers when the page is told to. */
function installFalseWorker(): void {
  window.Worker = class extends EventTarget {
    onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
    postMessage({ kind, requestId, baseRevision, plan: asked }: Record<string, never> & { plan: Plan }): void {
      if (kind !== "search") return;
      const places = asked.tasks.map(({ id }) => ({ id, start: 1000, bundleId: "b1" }));
      const data = {
        kind: "answer",
        requestId,
        baseRevision,
        nodesVisited: 1,
        canResume: false,
        status: "OPTIMAL",
        explanation: { summary: "", changed: [], omitted: [], blockers: [] },
        schedule: places.map(({ id, ...place }) => ({ taskId: id, assignment: place })),
        objective: {
          keptValue: 0,
          changedCount: 0,
          totalShiftMinutes: 0,
          finish: 1020,
          placements: places.map(({ id, ...place }) => ({ taskId: id, ...place })),
          omittedTaskIds: [],
        },
      };
      window.addEventListener("answer", () => this.onmessage?.(new MessageEvent("message", { data })), { once: true });
    }
    terminate(): void {}
  } as unknown as typeof Worker;
}

/** Lets the false worker answer, and waits until the page has dealt with it. */
const answer = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event("answer"));
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
  });

test("drops the answer to a search that an edit has ended, even when the edit is discarded", async ({ page }) => {
  await page.addInitScript(installFalseWorker);
  await openPlan(page, tight());
  await press(page, "Find a repair");
  await expect(page.getByRole("progressbar", { name: "Searching" })).toBeVisible();
  await block(page, "Print badges").click();
  await press(page, "5 minutes later");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await press(page, "Discard changes");
  await expect(repairPanel(page).getByRole("button", { name: "Find a repair" })).toBeEnabled();
  await answer(page);
  await expect(repairStatus(page)).toHaveText("");

  // The same answer to a question that still stands is heard.
  await press(page, "Find a repair");
  await expect(page.getByRole("progressbar", { name: "Searching" })).toBeVisible();
  await answer(page);
  await expect(repairStatus(page)).toContainText("breaks the rules of the plan, so it is not shown.");
});

test("withholds a suggestion that breaks the plan, whatever the worker claims for it", async ({ page }) => {
  await page.addInitScript(installFalseWorker);
  await openPlan(page, tight());
  await press(page, "Find a repair");
  await expect(page.getByRole("progressbar", { name: "Searching" })).toBeVisible();
  await answer(page);
  await expect(repairStatus(page)).toContainText("breaks the rules of the plan, so it is not shown.");
  await expect(repairStatus(page)).toContainText('would hold "Maya" at the same time.');
  await expect(card(page, /./)).toHaveCount(0);
  await expect(ghosts(page)).toHaveCount(0);
  expect(await storedPlan(page)).toEqual(tight());
});

test("stays inside the screen with two repairs open, side by side only where there is room", async ({
  page,
  isMobile,
}) => {
  await openFixture(page, "two-beat-one");
  await press(page, "We are late");
  await press(page, "Find a repair");
  const [first, second] = [await card(page, "Repair 1").boundingBox(), await card(page, "Repair 2").boundingBox()];
  if (first === null || second === null) throw new Error("The repairs are not drawn.");
  if (isMobile) expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  else expect(second.y).toBe(first.y);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  for (const control of await repairPanel(page).locator("input, button").all()) {
    await expect(control).toHaveAccessibleName(/\S/);
  }
});

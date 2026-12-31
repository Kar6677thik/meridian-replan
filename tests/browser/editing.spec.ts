import { expect, type Page, test } from "@playwright/test";
import { MAX_START, type Plan, type Task } from "../../src/domain/plan.ts";
import { decodeSnapshot, encodeSnapshot } from "../../src/domain/snapshot.ts";
import { plan, resource, task } from "../support.ts";
import {
  alert,
  block,
  decisions,
  dialog,
  download,
  editor,
  exportText,
  importText,
  openApp,
  press,
  pressTimes,
  ROWS,
  revision,
  savedPlan,
  status,
  tabTo,
  timeline,
} from "./organizer.ts";

// 1000 is 16:40 and 1090 is 18:10; see tests/support.ts.
const maya = resource("r1", { name: "Maya" });
const stage = resource("r2", { name: "Main stage" });
const login = task("t1", { title: "Fix login" });
const pitch = task("t2", { title: "Rehearse pitch" });
const at = (start: number, bundleId = "b1") => ({ assignment: { start, bundleId } });

async function openPlan(page: Page, tasks: readonly Task[], changes: Partial<Plan> = {}): Promise<void> {
  await page.goto("/");
  await importText(page, encodeSnapshot(plan({ resources: [maya, stage], tasks, ...changes })));
  await expect(revision(page)).toHaveText(String(changes.revision ?? 3));
}

async function storedPlan(page: Page): Promise<Plan> {
  const decoded = decodeSnapshot(await exportText(page));
  if (!decoded.ok) throw new Error("The exported plan cannot be read.");
  return decoded.plan;
}

test("places, pins and saves the hackathon plan with the keyboard alone, and restores it", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 26, 16, 30));
  await page.goto("/");
  await tabTo(page, page.getByLabel("Tasks"));
  await page.keyboard.insertText(ROWS);
  await tabTo(page, page.getByRole("button", { name: "Save plan" }));
  await page.keyboard.press("Enter");
  await expect(revision(page)).toHaveText("0");
  await expect(decisions(page)).toHaveText([
    '"Fix login" has no time yet.',
    '"Seed demo data" has no time yet.',
    '"Polish results page" has no time yet.',
    '"Record backup video" has no time yet.',
    '"Write submission" has no time yet.',
    '"Rehearse pitch" has no time yet.',
  ]);

  await tabTo(page, block(page, "Fix login"));
  // Minutes after 16:30, in the order in which "down" and "end" reach the tasks that have no time yet.
  const steps = [
    { title: "Fix login", fives: 0, place: "16:30 to 16:55 on Maya" },
    { title: "Seed demo data", fives: 0, place: "16:30 to 16:45 on Arjun" },
    { title: "Polish results page", fives: 5, place: "16:55 to 17:25 on Maya" },
    { title: "Record backup video", fives: 11, place: "17:25 to 17:45 on Lena" },
    { title: "Write submission", fives: 3, place: "16:45 to 17:05 on Arjun" },
    { title: "Rehearse pitch", fives: 15, place: "17:45 to 18:00 on Main stage" },
  ];
  for (const { title, fives, place } of steps) {
    await page.keyboard.press("Home");
    for (let tasks = 0; tasks < steps.length; tasks += 1) {
      if (await block(page, title).evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press("ArrowDown");
    }
    await expect(block(page, title)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(block(page, title)).toHaveAccessibleName(new RegExp(`^${title}, 16:30 to .*, not saved$`));
    await pressTimes(page, "Shift+ArrowRight", fives);
    await expect(status(page)).toHaveText(`${title}: ${place}. Not saved yet.`);
    await page.keyboard.press("p");
    // Still focused, although placing the task moved it to another row.
    await expect(block(page, title)).toBeFocused();
    await expect(block(page, title)).toHaveAccessibleName(`${title}, ${place}, pinned, not saved`);
  }
  await expect(decisions(page)).toHaveCount(0);
  await expect(revision(page)).toHaveText("0");

  await tabTo(page, page.getByRole("button", { name: "Save changes" }), "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("Saved as revision 1.");
  await expect(revision(page)).toHaveText("1");
  const saved = await exportText(page);

  await page.reload();
  await expect(revision(page)).toHaveText("1");
  for (const { title, place } of steps) {
    await expect(block(page, title)).toHaveAccessibleName(`${title}, ${place}, pinned`);
  }
  expect(await exportText(page)).toBe(saved);
});

test("moves by one and five minutes, changes the alternative and takes the time away", async ({ page }) => {
  const bundles = [
    { id: "b1", resourceIds: ["r1"] },
    { id: "b2", resourceIds: ["r1", "r2"] },
  ];
  await openPlan(page, [{ ...login, bundles, ...at(1030) }]);
  await tabTo(page, block(page, "Fix login"));
  for (const [key, words] of [
    ["ArrowRight", "17:11 to 17:31 on Maya"],
    ["Shift+ArrowRight", "17:16 to 17:36 on Maya"],
    ["ArrowLeft", "17:15 to 17:35 on Maya"],
    ["Shift+ArrowLeft", "17:10 to 17:30 on Maya"],
    ["b", "17:10 to 17:30 on Maya with Main stage"],
    ["Delete", "no time yet"],
  ] as const) {
    await page.keyboard.press(key);
    await expect(status(page)).toContainText(`Fix login: ${words}.`);
    await expect(block(page, "Fix login")).toBeFocused();
  }
});

test("shows a task on every resource it needs, but as one button", async ({ page }) => {
  const both = { bundles: [{ id: "b1", resourceIds: ["r1", "r2"] }] };
  await openPlan(page, [{ ...login, ...both, ...at(1030) }]);
  const rows = timeline(page).getByRole("group", { name: /^(?:Maya|Main stage)$/ });
  await expect(rows.nth(0)).toContainText("Fix login");
  await expect(rows.nth(1)).toContainText("Fix login");
  await expect(block(page, "Fix login")).toHaveCount(1);
  // The copy leads to the task too.
  await rows.nth(1).locator(".block").click();
  await expect(block(page, "Fix login")).toBeFocused();
});

test("lists an overlap as a decision, leads to it, and never shows it as saved", async ({ page }) => {
  await openPlan(page, [
    { ...login, ...at(1000) },
    { ...pitch, ...at(1020) },
  ]);
  await expect(page.getByText("Nothing needs a decision.")).toBeVisible();
  await block(page, "Rehearse pitch").click();
  await press(page, "5 minutes earlier");

  await expect(decisions(page)).toHaveText(['"Rehearse pitch" and "Fix login" would hold "Maya" at the same time.']);
  await expect(block(page, "Rehearse pitch")).toHaveAccessibleName(/16:55 to 17:15 on Maya, not saved$/);
  await expect(block(page, "Rehearse pitch")).toContainText("not saved");
  await expect(block(page, "Rehearse pitch")).toHaveCSS("border-left-style", "dashed");
  await expect(block(page, "Fix login")).toHaveCSS("border-left-style", "solid");
  await expect(page.getByText("You have unsaved changes. Revision 3 is still the saved plan.")).toBeVisible();
  await expect(savedPlan(page)).toContainText("planned for 17:00 on Maya");

  await decisions(page).click();
  await expect(block(page, "Rehearse pitch")).toBeFocused();
  await press(page, "5 minutes later");
  await expect(status(page)).toHaveText("Rehearse pitch: 17:00 to 17:20 on Maya. This is what is saved.");
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
});

test("makes a task optional only once it has a worth", async ({ page }) => {
  await openPlan(page, [login, { ...pitch, ...at(1000) }]);
  // Tab leads to the first task as drawn, and arrows from there.
  await tabTo(page, block(page, "Rehearse pitch"));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(editor(page).getByRole("heading")).toBeFocused();
  await editor(page).getByLabel("Title", { exact: true }).fill("Fix the login");
  await editor(page).getByLabel("May be left out").check();
  const worth = editor(page).getByLabel("Worth");
  await expect(worth).toHaveAccessibleDescription('Say what "Fix the login" is worth. Until then it must be done.');

  await press(page, "Save changes");
  await expect(status(page)).toHaveText("Nothing was saved. Correct the marked field first.");
  await expect(worth).toBeFocused();
  await worth.fill("0");
  await expect(worth).toHaveAccessibleDescription(/needs a whole-number value from 1/);
  await expect(revision(page)).toHaveText("3");

  await worth.fill("8");
  await expect(decisions(page)).toHaveText([
    '"Fix the login" is optional and has no time yet. Place it, or leave it out.',
  ]);
  await press(page, "Save changes");
  await expect(revision(page)).toHaveText("4");
  await page.reload();
  await expect(savedPlan(page)).toContainText("optional, worth 8");
  expect((await storedPlan(page)).tasks[0]).toEqual({
    ...login,
    title: "Fix the login",
    mandatory: false,
    value: 8,
  });
});

test("refuses to save over a second tab, keeps the changes for export and loads the newer plan", async ({
  context,
}) => {
  const first = await openApp(context);
  await openPlan(first, [{ ...login, ...at(1000) }]);
  const second = await openApp(context);
  await expect(revision(second)).toHaveText("3");

  await first.bringToFront();
  await block(first, "Fix login").click();
  await press(first, "5 minutes later");
  await second.bringToFront();
  await block(second, "Fix login").click();
  await press(second, "1 minute later");
  await press(second, "Save changes");
  await expect(revision(second)).toHaveText("4");
  const stored = await exportText(second);

  await press(first, "Save changes");
  await expect(alert(first)).toContainText("Nothing was saved, because the plan was changed elsewhere");
  await expect(alert(first)).toContainText("Revision 4 of plan demo is saved now.");
  await expect(alert(first)).toBeFocused();
  await expect(block(first, "Fix login")).toHaveAccessibleName(/16:45 to 17:05 on Maya, not saved$/);
  // A second try must be refused as well.
  await press(first, "Save changes");
  await expect(alert(first)).toContainText("Revision 4 of plan demo is saved now.");
  expect(await exportText(second)).toBe(stored);

  // Still offered after another change, which cannot make the edit any newer.
  await press(first, "5 minutes later");
  const rescued = await download(first, "Export my unsaved changes");
  expect(rescued.name).toBe("meridian-plan-unsaved-changes.json");
  expect(rescued.text).toContain('"start": 1010');

  await press(first, "Drop them and load the saved plan");
  await expect(alert(first)).toHaveCount(0);
  await expect(revision(first)).toHaveText("4");
  await expect(block(first, "Fix login")).toHaveAccessibleName("Fix login, 16:41 to 17:01 on Maya");
  await expect(first.getByRole("region", { name: "Saving" })).toBeFocused();
});

test("discarding after a refused save also loads the newer plan", async ({ context }) => {
  const first = await openApp(context);
  await openPlan(first, [{ ...login, ...at(1000) }]);
  const second = await openApp(context);
  await block(second, "Fix login").click();
  await press(second, "1 minute later");
  await press(second, "Save changes");
  await expect(revision(second)).toHaveText("4");

  await first.bringToFront();
  await block(first, "Fix login").click();
  await press(first, "5 minutes later");
  await press(first, "Save changes");
  await expect(alert(first)).toContainText("Revision 4 of plan demo is saved now.");
  await press(first, "Discard changes");
  await expect(alert(first)).toHaveCount(0);
  await expect(revision(first)).toHaveText("4");
  await expect(block(first, "Fix login")).toHaveAccessibleName("Fix login, 16:41 to 17:01 on Maya");
});

test("discards changes on request and warns before the page is left with some", async ({ page }) => {
  await openPlan(page, [{ ...login, ...at(1000) }]);
  await block(page, "Fix login").click();
  await press(page, "5 minutes later");
  const question = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const asked = await question;
  expect(asked.type()).toBe("beforeunload");
  await asked.dismiss();

  await expect(block(page, "Fix login")).toHaveAccessibleName(/16:45 to 17:05/);
  await press(page, "Discard changes");
  await expect(status(page)).toHaveText("The unsaved changes were discarded.");
  await expect(block(page, "Fix login")).toHaveAccessibleName("Fix login, 16:40 to 17:00 on Maya");
  // Nothing is left to warn about, so this reload asks nothing.
  page.on("dialog", () => {
    throw new Error("The page asked although nothing was unsaved.");
  });
  await page.reload();
  await expect(revision(page)).toHaveText("3");
});

test("names unsaved changes before an import replaces them, and keeps them otherwise", async ({ page }) => {
  await openPlan(page, [{ ...login, ...at(1000) }]);
  await block(page, "Fix login").click();
  await press(page, "5 minutes later");
  await importText(page, encodeSnapshot(plan({ id: "other", revision: 9 })));
  await expect(dialog(page)).toContainText("Your unsaved changes on this page will be lost too.");
  await press(page, "Keep the saved plan");
  await expect(block(page, "Fix login")).toHaveAccessibleName(/16:45 to 17:05 on Maya, not saved$/);

  await importText(page, encodeSnapshot(plan({ id: "other", revision: 9 })));
  await press(page, "Replace it");
  await expect(revision(page)).toHaveText("9");
  await expect(page.getByText("No unsaved changes. Revision 9 is saved.")).toBeVisible();
});

test("a change that was taken back does not come back over a newer plan", async ({ context }) => {
  const first = await openApp(context);
  await openPlan(first, [{ ...login, ...at(1000) }]);
  await block(first, "Fix login").click();
  await press(first, "5 minutes later");
  await press(first, "5 minutes earlier");
  await expect(first.getByText("No unsaved changes. Revision 3 is saved.")).toBeVisible();

  const second = await openApp(context);
  await block(second, "Fix login").click();
  await press(second, "1 minute later");
  await press(second, "Save changes");
  await expect(revision(second)).toHaveText("4");

  // Keeping the saved plan shows what is saved now, which the second tab changed.
  await first.bringToFront();
  await importText(first, encodeSnapshot(plan({ id: "other", revision: 9 })));
  await press(first, "Keep the saved plan");
  await expect(first.getByText("No unsaved changes. Revision 4 is saved.")).toBeVisible();
  await expect(block(first, "Fix login")).toHaveAccessibleName("Fix login, 16:41 to 17:01 on Maya");
});

test("shows a pin that time has passed as a problem, and records what happened instead", async ({ page }) => {
  await openPlan(page, [
    { ...login, ...at(1000), status: "pinned" },
    { ...pitch, ...at(1030) },
  ]);
  await tabTo(page, block(page, "Fix login"));
  await page.keyboard.press("ArrowRight");
  await expect(status(page)).toHaveText('"Fix login" is pinned. Unpin it first.');

  await page.getByLabel("Current time").fill("16:50");
  await expect(decisions(page)).toHaveText([/^"Fix login" is pinned to a time that has passed\./]);
  await decisions(page).click();
  await expect(block(page, "Fix login")).toBeFocused();
  await press(page, "It is running");
  await expect(decisions(page)).toHaveCount(0);
  await expect(block(page, "Fix login")).toHaveAccessibleName(/16:40 to 17:00 on Maya, running, not saved$/);

  // The estimate runs out: this plan cannot be saved until someone says what happened.
  await page.getByLabel("Current time").fill("17:05");
  await expect(decisions(page)).toHaveText([/^Before you can save: "Fix login" should be over by now\./]);
  await press(page, "Save changes");
  await expect(alert(page)).toContainText("Nothing was saved. Fix these first:");
  await expect(alert(page)).toContainText('"Fix login" should be over by now.');
  await editor(page).getByLabel("Expected minutes in total").fill("35");
  await expect(alert(page)).toHaveCount(0);
  // Now it runs until 17:15, five minutes into the pitch.
  await expect(decisions(page)).toHaveText([/would hold "Maya" at the same time/]);
  await editor(page).getByLabel("Really ended at").fill("17:02");
  await press(page, "It is finished");
  await expect(decisions(page)).toHaveCount(0);
  await press(page, "Save changes");
  await expect(revision(page)).toHaveText("4");
  expect(await storedPlan(page)).toMatchObject({
    now: 1025,
    tasks: [{ status: "finished", durationMinutes: 22, assignment: { start: 1000, bundleId: "b1" } }, {}],
  });
});

test("marks midnight, blocked time, now and the deadline on the timeline", async ({ page }) => {
  const resources = [{ ...maya, blocked: [{ start: 1445, end: 1450 }] }, stage];
  await openPlan(page, [{ ...login, ...at(1430) }], { now: 1420, deadline: 1480, resources });
  for (const label of ["Now 23:40", "Midnight, day 2 begins", "Deadline 00:40 (day 2)"]) {
    await expect(timeline(page).getByText(label)).toBeVisible();
  }
  await expect(timeline(page).getByRole("group", { name: "Maya" })).toContainText(
    "Unavailable from 00:05 (day 2) to 00:10 (day 2)",
  );
  await expect(block(page, "Fix login")).toHaveAccessibleName("Fix login, 23:50 to 00:10 (day 2) on Maya");
  await expect(decisions(page)).toHaveText([
    "Find a repair for 1 problem below, or decide one by one.",
    '"Fix login" would use "Maya" while it is blocked.',
  ]);

  // The block spans the ten minutes on either side of midnight, now is ten minutes before it
  // and the deadline half an hour after it.
  const lineAt = async (kind: string) => timeline(page).locator(`.track .line.${kind}`).first().boundingBox();
  const [now, midnight, deadline] = [await lineAt("now"), await lineAt("midnight"), await lineAt("deadline")];
  const box = await block(page, "Fix login").boundingBox();
  if (now === null || midnight === null || deadline === null || box === null) {
    throw new Error("The timeline is not drawn.");
  }
  expect(Math.abs(now.x - (box.x - box.width / 2))).toBeLessThan(3);
  expect(Math.abs(midnight.x - (box.x + box.width / 2))).toBeLessThan(3);
  // The deadline line is drawn to end at its minute, so that it stays inside the picture.
  expect(Math.abs(deadline.x + deadline.width - (box.x + box.width * 2.5))).toBeLessThan(3);
});

test("edits alternatives, dependencies, tasks and resources, and saves them as one revision", async ({ page }) => {
  await openPlan(page, [{ ...login, ...at(1000) }, pitch]);
  await block(page, "Rehearse pitch").click();
  const who = editor(page).getByRole("group", { name: "Who can do it" });
  await who.getByRole("button", { name: "Add alternative" }).click();
  await expect(who).toContainText("has an alternative with no resources");
  await who.getByRole("checkbox", { name: "Maya" }).check();
  await who.getByRole("checkbox", { name: "Main stage" }).check();
  await who.getByRole("button", { name: "Add alternative" }).click();
  await expect(status(page)).toHaveText("Rehearse pitch: can be done by Maya or Maya with Main stage. Not saved yet.");
  await who.getByRole("button", { name: "Remove alternative 1, Maya" }).click();
  await who.getByLabel("Short name of alternative 1").fill("on stage");
  await editor(page).getByRole("group", { name: "Waits for" }).getByLabel("Fix login").check();
  await editor(page).getByLabel("Start", { exact: true }).fill("17:00");
  await expect(editor(page).getByLabel("Done by", { exact: true })).toHaveValue("on stage");

  await block(page, "Fix login").click();
  await editor(page).getByRole("group", { name: "Waits for" }).getByLabel("Rehearse pitch").click();
  await expect(editor(page).getByRole("group", { name: "Waits for" })).toContainText("These tasks wait for each other");
  await expect(editor(page).getByLabel("Rehearse pitch")).not.toBeChecked();

  await page.getByLabel("Name of the new resource").fill("Lena");
  await press(page, "Add resource");
  await page.getByLabel("Title of the new task").fill("Print badges");
  await page.getByLabel("Its minutes").fill("5");
  await page.getByLabel("Its resource").selectOption("Lena");
  await press(page, "Add task");
  await expect(block(page, "Print badges")).toHaveAccessibleName("Print badges, no time yet, not saved");
  await expect(page.getByLabel("Title of the new task")).toHaveValue("");

  const lena = page.getByRole("region", { name: "Resources" }).getByRole("group", { name: "Lena" });
  await lena.getByLabel("Unavailable from").fill("16:45");
  await lena.getByLabel("Unavailable until").fill("16:55");
  await lena.getByRole("button", { name: "Block this time" }).click();
  await expect(timeline(page).getByRole("group", { name: "Lena" })).toContainText("Unavailable from 16:45 to 16:55");
  await lena.getByRole("button", { name: "Remove this resource" }).click();
  await expect(lena).toContainText('Still an alternative of "Print badges".');
  await page.getByLabel("Deadline").fill("18:20");

  await press(page, "Save changes");
  await expect(revision(page)).toHaveText("4");
  expect(await storedPlan(page)).toEqual(
    plan({
      revision: 4,
      deadline: 1100,
      resources: [maya, stage, resource("r3", { name: "Lena", blocked: [{ start: 1005, end: 1015 }] })],
      tasks: [
        { ...login, ...at(1000) },
        {
          ...pitch,
          bundles: [{ id: "on stage", resourceIds: ["r1", "r2"] }],
          predecessorIds: ["t1"],
          ...at(1020, "on stage"),
        },
        task("t03", { title: "Print badges", durationMinutes: 5, bundles: [{ id: "b1", resourceIds: ["r3"] }] }),
      ],
    }),
  );
});

test("removes a task and says who waited for it", async ({ page }) => {
  await openPlan(page, [
    { ...login, ...at(1000) },
    { ...pitch, ...at(1020), predecessorIds: ["t1"] },
  ]);
  await block(page, "Fix login").click();
  await press(page, "Remove this task");
  await expect(status(page)).toHaveText("Fix login: removed. No longer waiting for it: Rehearse pitch. Not saved yet.");
  await expect(block(page, "Fix login")).toHaveCount(0);
  await expect(savedPlan(page)).toContainText("Fix login");
  await expect(page.getByRole("region", { name: "Saving" })).toBeFocused();
});

test("takes the current time from the clock, also after midnight", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 27, 0, 5));
  await openPlan(page, [login], { now: 1430, deadline: 1480 });
  await press(page, "Use the clock");
  await expect(status(page)).toHaveText("Current time: 00:05 (day 2). Not saved yet.");
});

test("keeps the page usable for an imported plan with a start that is far away", async ({ page }) => {
  await openPlan(page, [{ ...login, ...at(MAX_START) }]);
  await expect(decisions(page)).toHaveText([
    "Find a repair for 1 problem below, or decide one by one.",
    '"Fix login" would end after the deadline.',
  ]);
  await tabTo(page, block(page, "Fix login"));
  await page.keyboard.press("Delete");
  await expect(block(page, "Fix login")).toHaveAccessibleName("Fix login, no time yet, not saved");
});

test("names every control, has one tab stop for the tasks, and goes through the page in reading order", async ({
  page,
}) => {
  await openPlan(page, [login, { ...pitch, ...at(1000) }], {
    resources: [{ ...maya, blocked: [{ start: 1050, end: 1060 }] }, stage],
  });
  await block(page, "Fix login").click();
  await press(page, "1 minute later");
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  for (const name of ["Next decisions", "Saving", "Timeline", "Edit “Fix login”", "Times", "Resources", "Saved plan"]) {
    await expect(page.getByRole("region", { name, exact: true })).toHaveCount(1);
  }

  const controls = page.locator("main :is(input, select, textarea, button):not([aria-hidden])");
  expect(await controls.count()).toBeGreaterThan(30);
  for (const control of await controls.all()) await expect(control).toHaveAccessibleName(/\S/);

  const stops = timeline(page).locator('button[tabindex="0"]');
  await expect(stops).toHaveCount(1);
  await expect(stops).toHaveAccessibleName(/^Fix login, /);

  // From the first control on, Tab meets the parts of the page in the order in which they are read.
  await decisions(page).first().focus();
  for (const next of [
    page.getByRole("button", { name: "Save changes" }),
    page.getByRole("button", { name: "Discard changes" }),
    block(page, "Fix login"),
    editor(page).getByLabel("Start", { exact: true }),
    editor(page).getByLabel("Title", { exact: true }),
    page.getByLabel("Title of the new task"),
    page.getByLabel("Current time"),
    page.getByLabel("Name of the new resource"),
    page.getByRole("button", { name: "Export plan" }),
  ]) {
    await tabTo(page, next);
  }

  // Focus has to be visible for someone who cannot use a pointer.
  await tabTo(page, block(page, "Fix login"), "Shift+Tab");
  await expect(block(page, "Fix login")).toHaveCSS("outline-style", "solid");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

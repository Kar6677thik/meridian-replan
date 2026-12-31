import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, test as base, expect, type Page } from "@playwright/test";
import { build } from "vite";
import { encodeSnapshot } from "../../src/domain/snapshot.ts";
import { plan, task } from "../support.ts";
import {
  block,
  card,
  dialog,
  exportText,
  importText,
  press,
  ROWS,
  repairPanel,
  revision,
  savePasted,
  status,
} from "./organizer.ts";
import { filesIn, ReleaseServer } from "./release-server.ts";

// These tests host the production build themselves, because they have to replace
// it with a second release and take the host away. "Offline" means both that the
// browser reports no network and that nothing answers at the address any more.

const PROJECT = fileURLToPath(new URL("../../", import.meta.url));
const FIRST_RELEASE = join(PROJECT, "dist");
/** One port per parallel worker, for the application and for a stranger's site. */
const APP_PORT = 18285;
const OTHER_PORT = 18290;

const test = base.extend<{ app: ReleaseServer; elsewhere: ReleaseServer }, { secondRelease: string }>({
  // A real build of the same source with one more statement, so its files get new names and hashes.
  secondRelease: [
    // biome-ignore lint/correctness/noEmptyPattern: the runner reads a fixture's needs from this pattern
    async ({}, use) => {
      const directory = mkdtempSync(join(tmpdir(), "meridian-release-"));
      await build({
        root: PROJECT,
        logLevel: "warn",
        build: { outDir: directory, emptyOutDir: true },
        plugins: [
          {
            name: "second-release",
            transform: (code, id) =>
              id.endsWith("/src/ui/main.tsx")
                ? { code: `${code}\ndocument.documentElement.dataset.release = "second";`, map: null }
                : null,
          },
        ],
      });
      await use(directory);
      rmSync(directory, { recursive: true });
    },
    { scope: "worker" },
  ],
  // biome-ignore lint/correctness/noEmptyPattern: as above
  app: async ({}, use, { parallelIndex }) => {
    const server = new ReleaseServer(APP_PORT + parallelIndex);
    server.deploy(FIRST_RELEASE);
    await server.start();
    await use(server);
    await server.stop();
  },
  // biome-ignore lint/correctness/noEmptyPattern: as above
  elsewhere: async ({}, use, { parallelIndex }) => {
    const server = new ReleaseServer(OTHER_PORT + parallelIndex);
    server.deploy(FIRST_RELEASE);
    await server.start();
    await use(server);
    await server.stop();
  },
  baseURL: async ({ app }, use) => use(app.origin),
  // Whatever a test here does, the application must not talk to anyone else.
  context: async ({ context, app }, use) => {
    const strangers: string[] = [];
    context.on("request", (request) => {
      const url = request.url();
      if (!url.startsWith(`${app.origin}/`) && !/^(?:data|blob):/.test(url)) strangers.push(url);
    });
    await use(context);
    const allowed = test.info().annotations.find(({ type }) => type === "calls")?.description;
    expect(strangers.filter((url) => allowed === undefined || !url.startsWith(allowed))).toEqual([]);
  },
});

const footer = (page: Page) => page.getByRole("contentinfo");
const updateButton = (page: Page) => page.getByRole("button", { name: "Reload to update" });
const release = (page: Page) => page.evaluate(() => document.documentElement.dataset.release ?? "first");
const cacheNames = (page: Page) => page.evaluate(() => caches.keys());

async function openInstalled(page: Page): Promise<void> {
  await page.goto("/");
  await expect(footer(page)).toContainText("Ready to work offline.");
}

async function goOffline(context: BrowserContext, app: ReleaseServer): Promise<void> {
  await app.stop();
  await context.setOffline(true);
}

/** What a browser does by itself some time after a deployment. */
async function findUpdate(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.ready).update();
  });
}

/** Every cached address, without the origin. */
const cachedPaths = (page: Page) =>
  page.evaluate(async () => {
    const addresses: string[] = [];
    for (const name of await caches.keys()) {
      for (const { url } of await (await caches.open(name)).keys()) addresses.push(url);
    }
    return addresses.sort();
  });

const addressesOf = (directory: string, origin: string) =>
  filesIn(directory)
    .filter((path) => path !== "sw.js")
    .map((path) => `${origin}/${path === "index.html" ? "" : path}`)
    .sort();

test("restores the exact revision offline, saves there, and restores that too", async ({ page, context, app }) => {
  await openInstalled(page);
  const tasks = [task("t1", { title: "Fix login", assignment: { start: 1000, bundleId: "b1" } })];
  const first = encodeSnapshot(plan({ id: "field", revision: 41, tasks }));
  await importText(page, first);
  await expect(revision(page)).toHaveText("41");

  await goOffline(context, app);
  const before = app.requested.length;
  await page.reload();
  await expect(revision(page)).toHaveText("41");
  expect(await exportText(page)).toBe(first);

  await block(page, "Fix login").click();
  await press(page, "5 minutes later");
  await press(page, "Save changes");
  await expect(revision(page)).toHaveText("42");
  const second = await exportText(page);
  expect(second).toContain('"start": 1005');
  await page.reload();
  await expect(revision(page)).toHaveText("42");
  expect(await exportText(page)).toBe(second);
  expect(app.requested.length).toBe(before);
});

test("rehearsal: reports a delay, repairs, buys five minutes and undoes, all offline after one visit", async ({
  page,
  context,
  app,
}) => {
  await openInstalled(page);
  expect((await cachedPaths(page)).filter((path) => /repair-worker.*\.js$/.test(path))).toHaveLength(1);
  const tasks = [
    task("t1", { title: "Fix login", status: "running", assignment: { start: 990, bundleId: "b1" } }),
    task("t2", { title: "Demo", mandatory: false, value: 8, assignment: { start: 1010, bundleId: "b1" } }),
    task("t3", { title: "Badges", mandatory: false, value: 5, assignment: { start: 1030, bundleId: "b1" } }),
  ];
  await importText(page, encodeSnapshot(plan({ deadline: 1060, tasks })));
  await expect(revision(page)).toHaveText("3");

  // The worker has never been started, so it can only come from the stored copy.
  expect(page.workers()).toHaveLength(0);
  await goOffline(context, app);
  const before = app.requested.length;
  await page.reload();
  await press(page, "We are late");
  await press(page, "Record it and look for a repair");
  await expect(card(page, "Repair 1").locator(".claim")).toHaveText("Proven best");
  await expect(card(page, "Repair 1")).toContainText("Badges, worth 5");
  expect(page.workers()).toHaveLength(1);
  await press(page, "Apply repair 1");
  await expect(status(page)).toHaveText("Repair applied. Saved as revision 5.");

  await page.reload();
  await expect(revision(page)).toHaveText("5");
  await press(page, "Undo the last repair…");
  await press(page, "Undo the repair");
  await expect(revision(page)).toHaveText("6");
  await press(page, "Compare with five more minutes");
  await expect(repairPanel(page)).toContainText("Both sides are proven.");
  await press(page, "Apply with deadline 17:45…");
  await expect(dialog(page)).toBeVisible();
  await press(page, "Move the deadline to 17:45 and apply");
  await expect(revision(page)).toHaveText("7");
  const stored = await exportText(page);
  expect(stored).toContain('"deadline": 1065');
  await page.reload();
  expect(await exportText(page)).toBe(stored);
  expect(app.requested.length).toBe(before);
});

test("works offline after one visit, without a reload in between, from any address", async ({ page, context, app }) => {
  await openInstalled(page);
  await goOffline(context, app);
  await page.goto("/some/old/bookmark?from=chat");
  await savePasted(page, ROWS);
  await expect(revision(page)).toHaveText("0");
});

test("stores every file of the build and nothing else", async ({ page, app, elsewhere }) => {
  test.info().annotations.push({ type: "calls", description: elsewhere.origin });
  await openInstalled(page);
  const expected = addressesOf(FIRST_RELEASE, app.origin);
  expect(expected.length).toBeGreaterThan(4);
  expect(await cachedPaths(page)).toEqual(expected);

  // A page that the worker controls asks a stranger, for something the build does not have, and with another method.
  const asked = await page.evaluate(async (stranger) => {
    await fetch(`${stranger}/icon.svg`, { mode: "no-cors" });
    const missing = await fetch("/not-in-the-build.json");
    const posted = await fetch("/icon.svg", { method: "POST" });
    return [navigator.serviceWorker.controller !== null, missing.status, posted.status];
  }, elsewhere.origin);
  expect(asked).toEqual([true, 404, 200]);
  expect(elsewhere.requested).toEqual(["/icon.svg"]);
  expect(app.requested).toContain("/not-in-the-build.json");
  expect(await cachedPaths(page)).toEqual(expected);
});

test("ships the licence of every package in the bundle, and shows it offline", async ({ page, context, app }) => {
  await openInstalled(page);
  await goOffline(context, app);
  await page.getByText("About and licences").click();
  await page.getByRole("link", { name: "under these licences" }).click();
  const notices = page.locator("body");
  for (const name of ["react", "react-dom", "scheduler"]) {
    await expect(notices).toContainText(new RegExp(`^${name} \\d+\\.\\d+\\.\\d+ \\(MIT\\)$`, "m"));
  }
  await expect(notices).toContainText("Permission is hereby granted, free of charge");
});

test("keeps the running release until the organizer reloads into the new one", async ({ page, app, secondRelease }) => {
  await openInstalled(page);
  const saved = encodeSnapshot(plan({ revision: 41 }));
  await importText(page, saved);
  await expect(revision(page)).toHaveText("41");
  const [firstCache] = await cacheNames(page);
  await expect(updateButton(page)).toHaveCount(0);

  app.deploy(secondRelease);
  await page.evaluate(() => Reflect.set(window, "untouched", true));
  await findUpdate(page);
  await expect(updateButton(page)).toBeVisible();
  expect(await release(page)).toBe("first");
  expect(await page.evaluate(() => Reflect.get(window, "untouched"))).toBe(true);

  // An ordinary reload is not consent: it brings back the same release, and the offer.
  await page.reload();
  await expect(updateButton(page)).toBeVisible();
  expect(await release(page)).toBe("first");
  expect(await cacheNames(page)).toContain(firstCache);

  await updateButton(page).click();
  await expect.poll(() => release(page).catch(() => "reloading")).toBe("second");
  await expect(revision(page)).toHaveText("41");
  await expect(footer(page)).toContainText("Ready to work offline.");
  await expect(updateButton(page)).toHaveCount(0);
  expect(await exportText(page)).toBe(saved);
  expect(await cacheNames(page)).not.toContain(firstCache);
  expect(await cachedPaths(page)).toEqual(addressesOf(secondRelease, app.origin));
});

test("offers the reload again when the organizer stays to keep unsaved edits", async ({ page, app, secondRelease }) => {
  await openInstalled(page);
  const tasks = [task("t1", { title: "Fix login", assignment: { start: 1000, bundleId: "b1" } })];
  await importText(page, encodeSnapshot(plan({ revision: 41, tasks })));
  await block(page, "Fix login").click();
  await press(page, "5 minutes later");
  app.deploy(secondRelease);
  await findUpdate(page);

  // Answered at once, because the click cannot finish while the question is open.
  const answered = page.waitForEvent("dialog").then((question) => question.dismiss());
  await updateButton(page).click();
  await answered;
  await expect(block(page, "Fix login")).toHaveAccessibleName(/16:45 to 17:05/);
  await expect(footer(page)).toContainText("Update ready.");
  expect(await release(page)).toBe("first");

  await press(page, "Save changes");
  await expect(revision(page)).toHaveText("42");
  await updateButton(page).click();
  await expect.poll(() => release(page).catch(() => "reloading")).toBe("second");
  await expect(revision(page)).toHaveText("42");
});

test("does not change the files under another open tab", async ({ page, context, app, secondRelease }) => {
  await openInstalled(page);
  const other = await context.newPage();
  await openInstalled(other);
  // A tab that only shows the licences runs no code, so it must not count.
  const reading = await context.newPage();
  await reading.goto("/third-party-notices.txt");

  app.deploy(secondRelease);
  await findUpdate(page);
  await page.bringToFront();
  await updateButton(page).click();
  await expect(footer(page)).toContainText("Meridian is open in another tab.");
  expect([await release(page), await release(other)]).toEqual(["first", "first"]);
  await other.reload();
  expect(await release(other)).toBe("first");

  await other.close();
  await page.bringToFront();
  await updateButton(page).click();
  await expect.poll(() => release(page).catch(() => "reloading")).toBe("second");
});

test("does not install a release that arrives damaged", async ({ page, context, app, secondRelease }) => {
  await openInstalled(page);
  app.deploy(secondRelease, (path, content) =>
    path.endsWith(".css") ? Buffer.concat([content, Buffer.from("/* cut */")]) : content,
  );
  await findUpdate(page).catch(() => {});
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.installing ?? null))
    .toBeNull();
  await expect(updateButton(page)).toHaveCount(0);
  await goOffline(context, app);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Meridian" })).toBeVisible();
  expect(await release(page)).toBe("first");
});

for (const [name, breakWorkers, reason] of [
  ["has no service workers", () => Reflect.deleteProperty(Navigator.prototype, "serviceWorker"), "no support for it"],
  [
    "refuses the service worker",
    () => {
      ServiceWorkerContainer.prototype.register = () =>
        Promise.reject(new DOMException("Denied by the test.", "SecurityError"));
    },
    "Denied by the test.",
  ],
] as const) {
  test(`still works, and says that it is not available offline, when the browser ${name}`, async ({ page }) => {
    await page.addInitScript(breakWorkers);
    await page.goto("/");
    await expect(footer(page)).toContainText("Not available offline.");
    await expect(footer(page)).toContainText(reason);
    await savePasted(page, ROWS);
    await expect(revision(page)).toHaveText("0");
    await page.reload();
    await expect(revision(page)).toHaveText("0");
  });
}

test("recovery drill: export, lose all site data, import, and have the identical plan", async ({
  page,
  context,
  app,
}) => {
  await openInstalled(page);
  await importText(page, encodeSnapshot(plan({ id: "drill", revision: 41 })));
  await expect(revision(page)).toHaveText("41");
  const exported = await exportText(page);

  const devtools = await context.newCDPSession(page);
  await devtools.send("Storage.clearDataForOrigin", { origin: app.origin, storageTypes: "all" });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Paste a plan" })).toBeVisible();

  await importText(page, exported);
  await expect(revision(page)).toHaveText("41");
  await page.reload();
  await expect(revision(page)).toHaveText("41");
  expect(await exportText(page)).toBe(exported);
});

import { defineConfig, devices } from "@playwright/test";

const APP_URL = "http://127.0.0.1:18201";
const HARNESS_URL = "http://127.0.0.1:18202";
const HARNESS_CONFIG = "--config tests/browser/vite.config.ts";
/** Run against the production build, at the size of a desktop and of a phone. */
const APP_SPECS = ["app.spec.ts", "editing.spec.ts", "offline.spec.ts", "repair.spec.ts", "storage-safety.spec.ts"];

/** A Chromium that is already installed; without it, the one that `npx playwright install chromium` fetched. */
const installedChromium = process.env.MERIDIAN_CHROMIUM;

export default defineConfig({
  testDir: "tests/browser",
  forbidOnly: true,
  // A test that passes only on the second try is a failure to explain, not to hide.
  retries: 0,
  fullyParallel: true,
  workers: 2,
  reporter: "list",
  use: {
    ...(installedChromium === undefined ? {} : { launchOptions: { executablePath: installedChromium } }),
  },
  projects: [
    {
      name: "storage",
      testMatch: ["indexeddb-plan-store.spec.ts", "stored-record.spec.ts"],
      use: { ...devices["Desktop Chrome"], baseURL: HARNESS_URL },
    },
    { name: "worker", testMatch: "repair-worker.spec.ts", use: { ...devices["Desktop Chrome"], baseURL: HARNESS_URL } },
    { name: "desktop", testMatch: APP_SPECS, use: { ...devices["Desktop Chrome"], baseURL: APP_URL } },
    { name: "mobile", testMatch: APP_SPECS, use: { ...devices["Pixel 7"], baseURL: APP_URL } },
  ],
  webServer: [
    // Serves what `npm run build` made: the tests must run against the real artifact.
    { command: "npm run preview", url: APP_URL, reuseExistingServer: false },
    {
      command: `npm run build -- ${HARNESS_CONFIG} && npm run preview -- ${HARNESS_CONFIG}`,
      url: `${HARNESS_URL}/harness.html`,
      reuseExistingServer: false,
    },
  ],
});

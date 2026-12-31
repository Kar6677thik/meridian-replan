import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { OfflineApp } from "../application/offline-app.ts";
import { watchStore } from "../application/watched-store.ts";
import type { Minute } from "../domain/plan.ts";
import { createServiceWorkerApp, createUnavailableOfflineApp } from "../offline/service-worker-app.ts";
import { createBrowserProtection } from "../storage/browser-persistence.ts";
import { createIndexedDbPlanStore } from "../storage/indexeddb-plan-store.ts";
import { startRepairWorker } from "../worker/start-repair-worker.ts";
import { createWorkerRepairSearch } from "../worker/worker-repair-search.ts";
import { App } from "./app.tsx";
import { AppStatus } from "./app-status.tsx";
import { UnsavedPlanNotice } from "./unsaved-plan.tsx";
import "./styles.css";
import "./app-status.css";

const MINUTES_PER_HOUR = 60;
/** The files that scripts/build adds to the production build. */
const SERVICE_WORKER_URL = `${import.meta.env.BASE_URL}sw.js`;
const NOTICES_URL = `${import.meta.env.BASE_URL}third-party-notices.txt`;

function currentMinute(): Minute {
  const now = new Date();
  return now.getHours() * MINUTES_PER_HOUR + now.getMinutes();
}

function createOfflineApp(): OfflineApp {
  if (!import.meta.env.PROD) return createUnavailableOfflineApp("Only the built application stores itself.");
  // Browsers count loopback addresses as secure.
  if (!window.isSecureContext) return createUnavailableOfflineApp("That needs a secure (https) address.");
  if (!("serviceWorker" in navigator)) return createUnavailableOfflineApp("This browser has no support for it.");
  return createServiceWorkerApp(navigator.serviceWorker, SERVICE_WORKER_URL, () => window.location.reload());
}

const container = document.getElementById("root");
if (container === null) throw new Error('index.html has no element with the id "root".');

// The composition root: the only place that picks a real store, search, clock and id source.
const planStore = createIndexedDbPlanStore(window.indexedDB);
const watched = watchStore(planStore, createBrowserProtection(navigator.storage));
// The worker itself starts with the first search, so a browser without workers can still edit and save.
const search = createWorkerRepairSearch(startRepairWorker, () => performance.now());
const offline = createOfflineApp();
createRoot(container).render(
  <StrictMode>
    <UnsavedPlanNotice storage={watched.state} />
    <App
      store={watched.store}
      records={planStore}
      search={search}
      currentMinute={currentMinute}
      newPlanId={() => crypto.randomUUID()}
    />
    <AppStatus offline={offline} storage={watched.state} noticesUrl={import.meta.env.PROD ? NOTICES_URL : null} />
  </StrictMode>,
);

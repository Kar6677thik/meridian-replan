import { applyRepair, undoRepair } from "../../src/application/apply-repair.ts";
import { compareDeadlines, previewRepairs } from "../../src/application/repair-preview.ts";
import { createIndexedDbPlanStore } from "../../src/storage/indexeddb-plan-store.ts";
import { startRepairWorker } from "../../src/worker/start-repair-worker.ts";
import { createWorkerRepairSearch } from "../../src/worker/worker-repair-search.ts";

const repair = {
  applyRepair,
  compareDeadlines,
  createWorkerRepairSearch,
  previewRepairs,
  startRepairWorker,
  undoRepair,
};

declare global {
  interface Window {
    createIndexedDbPlanStore: typeof createIndexedDbPlanStore;
    repair: typeof repair;
  }
}

/** Lets a test in Node reach the store and the worker in a page. The application never loads this file. */
window.createIndexedDbPlanStore = createIndexedDbPlanStore;
window.repair = repair;

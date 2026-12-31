import { describe, it } from "node:test";
import { createMemoryPlanStore } from "../../src/storage/memory-plan-store.ts";
import { type OpenTwoTabs, PLAN_STORE_CONTRACT } from "../application/plan-store.contract.ts";

const open: OpenTwoTabs = async () => {
  const store = createMemoryPlanStore();
  return [store, store];
};

describe("the in-memory plan store", () => {
  for (const { name, run } of PLAN_STORE_CONTRACT) it(name, () => run(open));
});

import { describe, it } from "node:test";
import { createMemoryPlanStore } from "../../src/storage/memory-plan-store.ts";
import { STORED_RECORD_CONTRACT } from "../application/stored-record.contract.ts";

describe("the in-memory plan store, holding a record it cannot read", () => {
  for (const { name, run } of STORED_RECORD_CONTRACT) {
    it(name, () =>
      run(async (record) => {
        const store = createMemoryPlanStore(record);
        return [store, store];
      }),
    );
  }
});

import type { RepairStore } from "../application/plan-store.ts";
import type { UnreadableRecords } from "../application/stored-record.ts";
import {
  compareBase,
  compareUnreadable,
  readStored,
  undoEffectOf,
  unreadableRecord,
  writeStored,
} from "./stored-text.ts";

/**
 * Keeps the plan as snapshot text, so nothing a caller holds can reach what is
 * stored. `record` is what an earlier release may have left behind.
 */
export function createMemoryPlanStore(record: string | null = null): RepairStore & UnreadableRecords {
  let saved = record;
  let beforeRepair: string | null = null;
  return {
    async load() {
      return readStored(saved);
    },
    async loadBeforeRepair() {
      return readStored(beforeRepair);
    },
    // Nothing here awaits, so no other save can run between the comparison and the write.
    async save(plan, base, undo) {
      const written = writeStored(plan);
      if (!written.ok) return written;
      const compared = compareBase(saved, base);
      if (!compared.ok) return compared;
      const effect = undoEffectOf(plan, base, undo);
      if (effect !== "keep") beforeRepair = effect === "remember" ? saved : null;
      saved = written.text;
      return compared;
    },
    async inspect() {
      return { ok: true, record: unreadableRecord(saved) };
    },
    async discard(agreed) {
      const compared = compareUnreadable(saved, agreed);
      if (compared.ok) saved = null;
      return compared;
    },
  };
}

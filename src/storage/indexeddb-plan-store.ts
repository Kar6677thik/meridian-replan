import type { LoadOutcome, RepairStore, StorageFailure, StoreOutcome } from "../application/plan-store.ts";
import type { DiscardOutcome, InspectOutcome, UnreadableRecords } from "../application/stored-record.ts";
import {
  compareBase,
  compareUnreadable,
  readStored,
  storageFailed,
  undoEffectOf,
  unreadableRecord,
  writeStored,
} from "./stored-text.ts";

const DATABASE_NAME = "meridian";
const DATABASE_VERSION = 1;
const OBJECT_STORE = "plans";
/** Storage holds one plan, so there is one record for it. */
const CURRENT_KEY = "current";
/** What the last accepted repair replaced. Absent when there is nothing to undo. */
const BEFORE_REPAIR_KEY = "before-repair";

type Settle<Outcome> = (outcome: Outcome) => void;

/**
 * Keeps the plan, and what the last repair replaced, as snapshot text in one
 * IndexedDB object store. Each call opens and closes its own connection, so an
 * idle tab never holds the database open.
 */
export function createIndexedDbPlanStore(factory: Pick<IDBFactory, "open">): RepairStore & UnreadableRecords {
  const loadRecord = (key: string): Promise<LoadOutcome> =>
    inTransaction<LoadOutcome>(factory, "readonly", (records, settle) => {
      readRecord(records, key, (text) => settle(readStored(text)), settle);
    });
  return {
    load: () => loadRecord(CURRENT_KEY),
    loadBeforeRepair: () => loadRecord(BEFORE_REPAIR_KEY),
    async save(plan, base, undo) {
      // Written out before the first await, so the caller may change its copy while the save is running.
      const written = writeStored(plan);
      if (!written.ok) return written;
      const effect = undoEffectOf(plan, base, undo);
      // The browser runs overlapping read-write transactions one after another, across tabs too.
      // Comparing and writing inside one is what lets only one of two concurrent saves win.
      return inTransaction<StoreOutcome>(factory, "readwrite", (records, settle) => {
        readRecord(
          records,
          CURRENT_KEY,
          (text) => {
            const compared = compareBase(text, base);
            if (compared.ok) {
              if (effect === "remember" && text !== null) records.put(text, BEFORE_REPAIR_KEY);
              if (effect === "forget") records.delete(BEFORE_REPAIR_KEY);
              records.put(written.text, CURRENT_KEY);
            }
            settle(compared);
          },
          settle,
        );
      });
    },
    inspect: () =>
      inTransaction<InspectOutcome>(factory, "readonly", (records, settle) => {
        readRaw(records, CURRENT_KEY, (raw) => settle({ ok: true, record: unreadableRecord(raw) }));
      }),
    discard: (agreed) =>
      inTransaction<DiscardOutcome>(factory, "readwrite", (records, settle) => {
        readRaw(records, CURRENT_KEY, (raw) => {
          const compared = compareUnreadable(raw, agreed);
          if (compared.ok) records.delete(CURRENT_KEY);
          settle(compared);
        });
      }),
  };
}

function readRecord(
  records: IDBObjectStore,
  key: string,
  use: (text: string | null) => void,
  refuse: Settle<StorageFailure>,
): void {
  readRaw(records, key, (record) => {
    if (record === undefined) use(null);
    else if (typeof record === "string") use(record);
    else refuse(storageFailed("The stored plan cannot be read. It is not text."));
  });
}

function readRaw(records: IDBObjectStore, key: string, use: (record: unknown) => void): void {
  const request = records.get(key);
  request.onsuccess = () => use(request.result);
}

/**
 * Runs `work` in one transaction. Its outcome counts only once the transaction
 * has completed, because a full disk may show up as late as the commit.
 */
async function inTransaction<Outcome>(
  factory: Pick<IDBFactory, "open">,
  mode: IDBTransactionMode,
  work: (records: IDBObjectStore, settle: Settle<Outcome>) => void,
): Promise<Outcome | StorageFailure> {
  try {
    const database = await openDatabase(factory);
    try {
      return await new Promise<Outcome>((resolve, reject) => {
        // Strict durability: "saved" has to survive a crash, not only a closed tab.
        const transaction = database.transaction(OBJECT_STORE, mode, { durability: "strict" });
        let settled: { readonly outcome: Outcome } | null = null;
        transaction.oncomplete = () => {
          if (settled === null) reject(new Error("The transaction completed without an outcome."));
          else resolve(settled.outcome);
        };
        transaction.onabort = () => {
          reject(transaction.error ?? new DOMException("The transaction was aborted.", "AbortError"));
        };
        work(transaction.objectStore(OBJECT_STORE), (outcome) => {
          settled = { outcome };
        });
      });
    } finally {
      database.close();
    }
  } catch (error) {
    // The browser reports every storage failure as a DOMException. Anything else is a defect.
    if (error instanceof DOMException) return storageFailed(`Browser storage failed: ${error.name}. ${error.message}`);
    throw error;
  }
}

function openDatabase(factory: Pick<IDBFactory, "open">): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
    let gaveUp = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore(OBJECT_STORE);
    };
    request.onsuccess = () => {
      if (gaveUp) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      gaveUp = true;
      reject(new DOMException("Another tab holds an older version open. Close it and try again.", "BlockedError"));
    };
  });
}

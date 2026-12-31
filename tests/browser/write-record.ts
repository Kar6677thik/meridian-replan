import type { Page } from "@playwright/test";

/** Puts a raw record where the application keeps its plan, as damage or a newer release would. The database must exist. */
export function writeRecord(page: Page, record: unknown): Promise<void> {
  return page.evaluate(
    (value) =>
      new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open("meridian");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const database = opening.result;
          const transaction = database.transaction("plans", "readwrite");
          transaction.objectStore("plans").put(value, "current");
          transaction.onabort = () => reject(transaction.error);
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
        };
      }),
    record,
  );
}

import type { Protection, StorageProtection } from "../application/watched-store.ts";

/**
 * Asks the browser not to evict this site's data. `manager` is undefined
 * outside a secure context, where the browser offers no such promise.
 */
export function createBrowserProtection(
  manager: Pick<StorageManager, "persist" | "persisted"> | undefined,
): StorageProtection {
  const ask = async (question: "persist" | "persisted"): Promise<Protection> => {
    if (manager === undefined) return "unavailable";
    try {
      return (await manager[question]()) ? "granted" : "refused";
    } catch {
      // The browser would not even answer, for example because the page has no origin of its own. No promise was made.
      return "unavailable";
    }
  };
  return { check: () => ask("persisted"), request: () => ask("persist") };
}

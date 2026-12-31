import type { Plan } from "../domain/plan.ts";
import { encodeSnapshot } from "../domain/snapshot.ts";
import { createObservable, type Observable } from "./observable.ts";
import type { LoadOutcome, PlanVersion, RepairStore, StoreOutcome } from "./plan-store.ts";

/** Whether the browser promised to keep the saved plan when the disk runs low. */
export type Protection = "granted" | "refused" | "unavailable";

export interface StorageProtection {
  /** What was promised before. It never asks the organizer anything. */
  check(): Promise<Protection>;
  /** Asks for the promise. Some browsers show a prompt, so the answer may take minutes or never come. */
  request(): Promise<Protection>;
}

/** A plan that this tab holds and cannot find in storage. */
export interface UnsavedPlan {
  readonly plan: Plan;
  readonly reason: string;
}

export interface StorageState {
  /** Null until there is a saved plan to protect and the browser has answered. */
  readonly protection: Protection | null;
  readonly unsaved: UnsavedPlan | null;
}

export interface WatchedStore {
  /** Behaves exactly like the store it watches. */
  readonly store: RepairStore;
  readonly state: Observable<StorageState>;
}

const EMPTIED = "The browser no longer has the saved plan. It may have deleted it to free space.";

/**
 * Watches every load and save, so that whatever use case or screen started it,
 * a plan that did not reach storage can be exported, and the browser is asked
 * for protection once there is something to protect.
 */
export function watchStore(store: RepairStore, protection: StorageProtection): WatchedStore {
  const state = createObservable<StorageState>({ protection: null, unsaved: null });
  /** The last plan known to have been in storage: the only copy left if storage is emptied. */
  let held: Plan | null = null;
  let asked = false;

  const update = (changes: Partial<StorageState>): void => state.set({ ...state.current(), ...changes });

  // Never awaited by a load or save: protection is a promise about later, and must not hold up the organizer.
  async function protect(question: "check" | "request"): Promise<void> {
    const answer = await protection[question]();
    // A late answer to the question before must not replace the answer to the request.
    if (question === "request" || !asked) update({ protection: answer });
  }

  /** Offers the plan this tab still holds, unless a newer one is already waiting to be rescued. */
  function offerHeld(reason: string): void {
    if (held !== null && state.current().unsaved === null) update({ unsaved: { plan: held, reason } });
  }

  function afterLoad(outcome: LoadOutcome): void {
    if (!outcome.ok || outcome.plan === null) {
      offerHeld(outcome.ok ? EMPTIED : outcome.message);
      return;
    }
    held = outcome.plan;
    const { unsaved } = state.current();
    // Another tab may have saved something else under the same revision, so only equal content counts as saved.
    if (unsaved !== null && encodeSnapshot(unsaved.plan) === encodeSnapshot(held)) update({ unsaved: null });
    if (!asked) void protect("check");
  }

  function afterSave(plan: Plan, base: PlanVersion | null, outcome: StoreOutcome): void {
    if (outcome.ok) {
      held = plan;
      update({ unsaved: null });
      if (asked) return;
      asked = true;
      void protect("request");
    } else if (outcome.code === "storage_failed") {
      update({ unsaved: { plan, reason: outcome.message } });
    } else if (outcome.stored === null && base !== null) {
      // An edit is newer than what this tab holds. A replacement still has its file or rows, so the old plan is what is lost.
      if (plan.id === base.planId) update({ unsaved: { plan, reason: EMPTIED } });
      else offerHeld(EMPTIED);
    }
  }

  return {
    state,
    store: {
      ...store,
      async load() {
        const outcome = await store.load();
        afterLoad(outcome);
        return outcome;
      },
      async save(plan, base, undo) {
        const outcome = await store.save(plan, base, undo);
        afterSave(plan, base, outcome);
        return outcome;
      },
    },
  };
}

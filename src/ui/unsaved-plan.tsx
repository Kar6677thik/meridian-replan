import { useSyncExternalStore } from "react";
import type { Observable } from "../application/observable.ts";
import type { StorageState } from "../application/watched-store.ts";
import { encodeSnapshot } from "../domain/snapshot.ts";
import { downloadPlanFile } from "./plan-file.ts";

const countTasks = (count: number): string => (count === 1 ? "1 task" : `${count} tasks`);

/** Offers a plan that did not reach storage as a file, whichever action it came from. */
export function UnsavedPlanNotice({ storage }: { readonly storage: Observable<StorageState> }) {
  const { unsaved } = useSyncExternalStore(storage.subscribe, storage.current);
  if (unsaved === null) return null;
  const { plan, reason } = unsaved;
  return (
    <section className="unsaved-plan" aria-labelledby="unsaved-heading">
      <h2 id="unsaved-heading">This plan is only in this tab</h2>
      <p>
        Plan {plan.id}, revision {plan.revision}, with {countTasks(plan.tasks.length)}, is not saved. {reason}
      </p>
      <p>Download it before you close or reload this tab. You can import the file later.</p>
      <button type="button" onClick={() => downloadPlanFile(encodeSnapshot(plan))}>
        Download the unsaved plan
      </button>
    </section>
  );
}

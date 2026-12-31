import { countRepairable, type Decision } from "../application/next-decisions.ts";
import { count } from "./describe-repair.ts";

export interface DecisionListProps {
  readonly decisions: readonly Decision[];
  /** Goes to the task, or with null to the plan's own times. */
  readonly onGo: (taskId: string | null) => void;
  /** Looks for a repair of the whole plan; null while the plan on screen is not the saved one. */
  readonly onRepair: (() => void) | null;
}

/** What needs the organizer, most pressing first. Choosing an entry goes to the task it names. */
export function DecisionList({ decisions, onGo, onRepair }: DecisionListProps) {
  const repairable = countRepairable(decisions);
  return (
    <section aria-labelledby="decisions-heading">
      <h2 id="decisions-heading">Next decisions</h2>
      {decisions.length === 0 ? (
        <p>Nothing needs a decision. Every task has a place that works.</p>
      ) : (
        <ol className="decisions" aria-labelledby="decisions-heading">
          {onRepair !== null && repairable > 0 && (
            <li className="repair">
              <button type="button" onClick={onRepair}>
                Find a repair for {count(repairable, "problem")} below, or decide one by one.
              </button>
            </li>
          )}
          {decisions.map(({ kind, code, taskId, message }) => (
            <li key={JSON.stringify([code, taskId, message])} className={kind}>
              <button type="button" onClick={() => onGo(taskId)}>
                {kind === "invalid" ? `Before you can save: ${message}` : message}
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

import { useEffect, useState } from "react";
import type { Undone, UndoPreview, UndoPreviewOutcome } from "../application/apply-repair.ts";
import type { RecordDelayOutcome } from "../application/record-delay.ts";
import type { RepairProposal } from "../application/repair-preview.ts";
import type { DelayReport } from "../domain/delay.ts";
import { isWholeNumberIn, type Minute, type Plan } from "../domain/plan.ts";
import { hasStarted } from "../domain/schedule.ts";
import { readNumber } from "./clock-field.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { clockTime } from "./describe-plan.ts";
import { count, describeWork } from "./describe-repair.ts";
import { describeReleasedPins, describeUndo } from "./describe-undo.ts";
import { DraftField } from "./draft-field.tsx";
import { focusElement, REPAIR_WORK_ID, SAVE_BAR_ID } from "./focus.ts";
import { ComparisonResults, PreviewResults } from "./repair-results.tsx";
import type { RepairDesk, RepairQuestion } from "./repair-work.ts";
import { ReportForm } from "./report-form.tsx";

/** Far more than a search gets through in one session. */
const MAX_STEPS_PER_SEARCH = 10_000_000;

export interface RepairActions {
  readonly desk: RepairDesk;
  /** Null while it is not known whether there is anything to undo. */
  readonly undo: UndoPreviewOutcome | null;
  /** Pins that were given up on this page while a delay was reported. */
  readonly releasedPinIds: readonly string[];
  /** Records a delay and then looks for a repair. What the form cannot show itself is shown as a problem. */
  readonly onReport: (report: DelayReport) => Promise<RecordDelayOutcome | null>;
  /** `agreedDeadline` is the new deadline that the organizer agreed to, or null if they were not asked. */
  readonly onApply: (proposal: RepairProposal, agreedDeadline: Minute | null) => Promise<Plan | null>;
  readonly onUndo: () => Promise<Undone | null>;
}

export interface RepairPanelProps extends RepairActions {
  readonly saved: Plan;
  readonly pending: boolean;
  readonly currentMinute: () => Minute;
  /** False, after saying why, while a field holds text that saving would lose. */
  readonly isReady: () => boolean;
  /** Tells the organizer something about a saved plan. */
  readonly say: (text: string, about: Plan) => void;
  readonly focusOn: (elementId: string) => void;
}

type Question =
  | { readonly kind: "deadline"; readonly proposal: RepairProposal; readonly newDeadline: Minute }
  | { readonly kind: "undo"; readonly preview: UndoPreview };

/**
 * Reports a delay, looks for repairs, and applies or undoes one. All of it
 * starts from the saved plan, so it waits until nothing is unsaved.
 */
export function RepairPanel({
  saved,
  pending,
  desk,
  undo,
  releasedPinIds,
  currentMinute,
  isReady,
  say,
  focusOn,
  onReport,
  onApply,
  onUndo,
}: RepairPanelProps) {
  const [isReporting, setIsReporting] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const { work, maxExpansions } = desk;
  const isSearching = work?.kind === "searching";
  const kind = work?.kind;
  useEffect(() => {
    // The button that was pressed may be gone by now, and the focus with it.
    if (kind !== undefined && document.activeElement === document.body) focusElement(REPAIR_WORK_ID);
  }, [kind]);

  if (pending) {
    return (
      <section aria-labelledby="repair-heading">
        <h2 id="repair-heading">Repair</h2>
        <p>Save or discard your changes first. Delays and repairs start from the saved plan.</p>
      </section>
    );
  }

  function ask(next: RepairQuestion): void {
    if (!isReady()) return;
    desk.ask(saved, next);
    focusOn(REPAIR_WORK_ID);
  }

  async function report(facts: DelayReport): Promise<RecordDelayOutcome | null> {
    if (!isReady()) return null;
    const outcome = await onReport(facts);
    if (outcome?.ok !== true) return outcome;
    say(`Recorded as fact. Saved as revision ${outcome.plan.revision}.`, outcome.plan);
    focusOn(REPAIR_WORK_ID);
    return outcome;
  }

  async function apply(proposal: RepairProposal, agreedDeadline: Minute | null): Promise<void> {
    setQuestion(null);
    const next = await onApply(proposal, agreedDeadline);
    if (next === null) return;
    const deadline = agreedDeadline === null ? "" : ` The deadline is now ${clockTime(next.deadline)}.`;
    say(`Repair applied.${deadline} Saved as revision ${next.revision}.`, next);
    focusOn(SAVE_BAR_ID);
  }

  async function takeBack(): Promise<void> {
    setQuestion(null);
    const undone = await onUndo();
    if (undone === null) return;
    const { plan, conflicts } = undone;
    const clash =
      conflicts.length === 0
        ? ""
        : ` The earlier places have ${count(conflicts.length, "problem")} now. They are listed under the next decisions.`;
    say(`Repair undone. Saved as revision ${plan.revision}.${clash}`, plan);
    focusOn(SAVE_BAR_ID);
  }

  const results = {
    onShow: desk.show,
    onApply: (proposal: RepairProposal) => {
      if (!isReady()) return;
      const { newDeadline } = proposal;
      if (newDeadline === null) void apply(proposal, null);
      else setQuestion({ kind: "deadline", proposal, newDeadline });
    },
    searchLonger: (
      <button
        type="button"
        onClick={() => {
          if (work?.kind === "repairs") ask({ kind: "repairs", previous: work.previews });
          if (work?.kind === "deadlines") ask({ kind: "deadlines", previous: work.comparison });
        }}
      >
        Search longer, {count(maxExpansions, "more step")}
      </button>
    ),
  };

  return (
    <section aria-labelledby="repair-heading">
      <h2 id="repair-heading">Repair</h2>
      <div className="buttons">
        <button
          type="button"
          disabled={isSearching}
          aria-expanded={isReporting}
          onClick={() => setIsReporting(!isReporting)}
        >
          We are late
        </button>
        <button type="button" disabled={isSearching} onClick={() => ask({ kind: "repairs", previous: null })}>
          Find a repair
        </button>
        <button type="button" disabled={isSearching} onClick={() => ask({ kind: "deadlines", previous: null })}>
          Compare with five more minutes
        </button>
        {undo?.ok === true && (
          <button
            type="button"
            disabled={isSearching}
            onClick={() => {
              if (isReady()) setQuestion({ kind: "undo", preview: undo });
            }}
          >
            Undo the last repair…
          </button>
        )}
      </div>
      <UndoUnavailable undo={undo} />
      <DraftField
        label="Steps per search"
        type="number"
        value={String(maxExpansions)}
        disabled={isSearching}
        commit={(text) => {
          const steps = readNumber(text);
          if (!isWholeNumberIn(steps, 1, MAX_STEPS_PER_SEARCH)) {
            return `Enter a whole number from 1 to ${MAX_STEPS_PER_SEARCH}.`;
          }
          desk.setMaxExpansions(steps);
          return null;
        }}
      />
      {isReporting && !isSearching && (
        <ReportForm
          key={`${saved.id}/${saved.revision}`}
          plan={saved}
          currentMinute={currentMinute}
          onReport={report}
          onRecorded={() => setIsReporting(false)}
        />
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would announce a form where there is none */}
      <div id={REPAIR_WORK_ID} role="group" aria-label="Search for a repair" tabIndex={-1}>
        <p role="status">{describeWork(work)}</p>
        {isSearching && (
          <>
            <progress aria-label="Searching" />
            <div className="buttons">
              <button type="button" onClick={desk.cancel}>
                Cancel
              </button>
            </div>
          </>
        )}
        {work?.kind === "repairs" && <PreviewResults previews={work.previews} shown={work.shown} {...results} />}
        {work?.kind === "deadlines" && (
          <ComparisonResults comparison={work.comparison} shown={work.shown} {...results} />
        )}
        {(work?.kind === "repairs" || work?.kind === "deadlines") && (
          <PassedPins
            plan={saved}
            onRelease={(taskId) => void report({ now: saved.now, late: [], releasedPinIds: [taskId] })}
          />
        )}
      </div>
      {question?.kind === "deadline" && (
        <ConfirmDialog
          question={`Move the deadline to ${clockTime(question.newDeadline)}?`}
          keep={`Keep ${clockTime(saved.deadline)}`}
          confirm={`Move the deadline to ${clockTime(question.newDeadline)} and apply`}
          onKeep={() => setQuestion(null)}
          onConfirm={() => void apply(question.proposal, question.newDeadline)}
        >
          <p>
            The saved deadline is {clockTime(saved.deadline)}. This repair only works if the plan may end at{" "}
            {clockTime(question.newDeadline)}, so applying it changes the saved deadline too. Make sure that you really
            have these five minutes.
          </p>
        </ConfirmDialog>
      )}
      {question?.kind === "undo" && (
        <ConfirmDialog
          question="Undo the last repair?"
          keep="Keep the plan as it is"
          confirm="Undo the repair"
          onKeep={() => setQuestion(null)}
          onConfirm={() => void takeBack()}
        >
          <UndoConsequences preview={question.preview} releasedPinIds={releasedPinIds} />
        </ConfirmDialog>
      )}
    </section>
  );
}

function UndoConsequences({
  preview,
  releasedPinIds,
}: {
  readonly preview: UndoPreview;
  readonly releasedPinIds: readonly string[];
}) {
  const { conflicts, plan } = preview;
  const changes = describeUndo(preview);
  const started = plan.tasks.filter(hasStarted).length;
  return (
    <>
      <p>
        {changes.length === 0
          ? "No place, pin or deadline changes."
          : "This goes back to the plan before the repair. It also replaces what you chose after it. Exactly this changes:"}
      </p>
      <ul>
        {changes.map((words) => (
          <li key={words}>{words}</li>
        ))}
      </ul>
      <p>
        The current time, {clockTime(plan.now)}, and the {count(started, "task")} recorded as started stay as they are.
      </p>
      <p>{describeReleasedPins(preview, releasedPinIds)}</p>
      {conflicts.length > 0 && (
        <>
          <p>The earlier places do not work any more, so you will have to decide again:</p>
          <ul>
            {conflicts.map(({ message }) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** Says why there is no undo, but not that there was never a repair. */
function UndoUnavailable({ undo }: { readonly undo: UndoPreviewOutcome | null }) {
  if (undo === null || undo.ok || undo.code === "nothing_to_undo") return null;
  if (undo.code === "storage_failed") return <p>Whether a repair can be undone could not be read. {undo.message}</p>;
  return (
    <p>
      The last repair can no longer be undone, because its earlier places contradict what was recorded since:{" "}
      {undo.errors.map(({ message }) => message).join(" ")}
    </p>
  );
}

/** A pin that has passed cannot be met, whatever else moves. Only the organizer can give it up. */
function PassedPins({ plan, onRelease }: { readonly plan: Plan; readonly onRelease: (taskId: string) => void }) {
  return plan.tasks.map(({ id, title, assignment, status }) =>
    status === "pinned" && assignment !== null && assignment.start < plan.now ? (
      <div key={id}>
        <p>
          “{title}” is pinned to {clockTime(assignment.start)}, which has passed, so no repair can keep it.
        </p>
        <button type="button" onClick={() => onRelease(id)}>
          Release the pin on “{title}” and search again
        </button>
      </div>
    ) : null,
  );
}

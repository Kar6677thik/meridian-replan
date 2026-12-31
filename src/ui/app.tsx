import { type ChangeEvent, useCallback, useEffect, useState } from "react";
import { applyRepair, type Undone, undoRepair } from "../application/apply-repair.ts";
import { hasUnsavedChanges } from "../application/edit-result.ts";
import type { PlanVersion, RepairStore } from "../application/plan-store.ts";
import { type RecordDelayOutcome, recordDelay } from "../application/record-delay.ts";
import type { RepairProposal } from "../application/repair-preview.ts";
import type { RepairSearch } from "../application/repair-search.ts";
import {
  type CreateOutcome,
  createPlan,
  exportEdit,
  exportPlan,
  type ImportOutcome,
  importPlan,
  saveEdit,
} from "../application/saved-plan.ts";
import type { UnreadableRecords } from "../application/stored-record.ts";
import type { DelayReport } from "../domain/delay.ts";
import type { Minute, Plan } from "../domain/plan.ts";
import { describeRefusal, describeStepRefusal, type Problem } from "./describe-refusal.ts";
import { focusElement, REPAIR_WORK_ID, SAVE_BAR_ID } from "./focus.ts";
import { PasteForm } from "./paste-form.tsx";
import { PlanEditor } from "./plan-editor.tsx";
import { downloadPlanFile, readPlanFile } from "./plan-file.ts";
import { PlanView } from "./plan-view.tsx";
import { ProblemAlert } from "./problem-alert.tsx";
import { useRepairDesk, useUndoPreview } from "./repair-work.ts";
import { ReplaceDialog } from "./replace-dialog.tsx";
import { UnreadablePlan } from "./unreadable-plan.tsx";

export interface AppProps {
  readonly store: RepairStore;
  /** Lets the organizer discard a saved plan that the store cannot read. */
  readonly records: UnreadableRecords;
  readonly search: RepairSearch;
  /** Minutes since local midnight, now. */
  readonly currentMinute: () => Minute;
  /** Must never repeat an id: that is how another tab notices that its plan was replaced. */
  readonly newPlanId: () => string;
}

type Screen =
  | { readonly kind: "loading" }
  | { readonly kind: "unreadable"; readonly message: string }
  | { readonly kind: "ready"; readonly plan: Plan | null };

const UNSAVED_FILE_NAME = "meridian-plan-unsaved-changes.json";

/** A save that can be repeated with the organizer's consent to lose the named plan. */
type Save = (replacing: PlanVersion | null) => Promise<CreateOutcome | ImportOutcome>;

interface Question {
  readonly save: Save;
  readonly stored: PlanVersion | null;
}

/** Pins that were given up while a delay was reported. The plan format has no place for them. */
interface ReleasedPins {
  readonly planId: string;
  readonly taskIds: readonly string[];
}

export function App({ store, records, search, currentMinute, newPlanId }: AppProps) {
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Plan | null>(null);
  const [released, setReleased] = useState<ReleasedPins | null>(null);

  const saved = screen.kind === "ready" ? screen.plan : null;
  // An edit keeps the id and revision it started from, so it ends by itself once another version is shown.
  const draft = edit !== null && edit.id === saved?.id && edit.revision === saved.revision ? edit : saved;
  const pending = saved !== null && draft !== null && hasUnsavedChanges(saved, draft);
  const desk = useRepairDesk(search, pending ? null : saved);
  const undo = useUndoPreview(store, saved);
  const releasedPinIds = released !== null && released.planId === saved?.id ? released.taskIds : [];

  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);

  const load = useCallback(async (): Promise<Plan | null> => {
    const loaded = await store.load();
    setScreen(loaded.ok ? { kind: "ready", plan: loaded.plan } : { kind: "unreadable", message: loaded.message });
    return loaded.ok ? loaded.plan : null;
  }, [store]);

  useEffect(() => {
    void load();
  }, [load]);

  /** One action at a time: a second click must not start a second save. */
  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setProblem(null);
    setQuestion(null);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  async function attempt(save: Save, replacing: PlanVersion | null): Promise<void> {
    const outcome = await save(replacing);
    if (outcome.ok) show(outcome.plan);
    else if (outcome.code === "replacement_not_confirmed") setQuestion({ save, stored: outcome.stored });
    else setProblem(describeRefusal(outcome));
  }

  function show(plan: Plan): void {
    setScreen({ kind: "ready", plan });
    setEdit(null);
  }

  function changeDraft(next: Plan): void {
    setEdit(next);
    // An edit changes the question, so an answer to the old one must not come back with "Discard changes".
    desk.clear();
    // Whatever was wrong with the last save may be fixed now. A plan that changed elsewhere stays changed.
    if (problem?.wayOut === undefined) setProblem(null);
  }

  async function saveDraft(): Promise<Plan | null> {
    let next: Plan | null = null;
    await run(async () => {
      if (draft === null) return;
      const outcome = await saveEdit(store, draft);
      if (outcome.ok) {
        next = outcome.plan;
        show(outcome.plan);
      } else setProblem(describeRefusal(outcome));
    });
    return next;
  }

  function exportDraft(): void {
    if (draft === null) return;
    const outcome = exportEdit(draft);
    if (outcome.ok) downloadPlanFile(outcome.text, UNSAVED_FILE_NAME);
    else setProblem({ ...describeRefusal(outcome), wayOut: "drop_edit" });
  }

  /** After another tab was faster: goes on from what is saved now, and may look for a repair of that at once. */
  async function loadSaved(andRepair = false): Promise<void> {
    setEdit(null);
    await run(async () => {
      const loaded = await load();
      if (andRepair && loaded !== null) desk.ask(loaded, { kind: "repairs", previous: null });
    });
    focusElement(andRepair ? REPAIR_WORK_ID : SAVE_BAR_ID);
  }

  /** The delay is saved first and by itself, so it stays true whatever becomes of the search. */
  async function report(facts: DelayReport): Promise<RecordDelayOutcome | null> {
    let answer: RecordDelayOutcome | null = null;
    await run(async () => {
      if (saved === null) return;
      const outcome = await recordDelay(store, saved, facts);
      answer = outcome;
      if (outcome.ok) {
        setReleased({ planId: saved.id, taskIds: [...releasedPinIds, ...facts.releasedPinIds] });
        show(outcome.plan);
        desk.ask(outcome.plan, { kind: "repairs", previous: null });
      } else if (outcome.code !== "invalid_report" && outcome.code !== "pins_in_the_way") {
        setProblem(describeStepRefusal("report", outcome));
      }
    });
    return answer;
  }

  async function apply(proposal: RepairProposal, agreedDeadline: Minute | null): Promise<Plan | null> {
    let next: Plan | null = null;
    await run(async () => {
      const outcome = await applyRepair(store, proposal, agreedDeadline);
      if (outcome.ok) {
        next = outcome.plan;
        show(outcome.plan);
        return;
      }
      setProblem(describeStepRefusal("apply", outcome));
      // It would be refused again, so it must not stay on offer.
      if (outcome.code === "stale_revision") desk.clear();
    });
    return next;
  }

  async function undoLast(): Promise<Undone | null> {
    let undone: Undone | null = null;
    await run(async () => {
      if (saved === null) return;
      const outcome = await undoRepair(store, saved);
      if (outcome.ok) {
        undone = outcome;
        show(outcome.plan);
      } else setProblem(describeStepRefusal("undo", outcome));
    });
    return undone;
  }

  function create(rows: string, minutesLeft: number): void {
    const now = currentMinute();
    const session = { planId: newPlanId(), now, deadline: now + minutesLeft };
    void run(() => attempt((replacing) => createPlan(store, rows, session, replacing), null));
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>): void {
    const input = event.target;
    const file = input.files?.[0];
    if (file === undefined) return;
    void run(async () => {
      const text = await readPlanFile(file);
      // Cleared so that choosing the same file again, once corrected, counts as a change.
      input.value = "";
      if (text === null) setProblem({ summary: "The file could not be read. Nothing was changed.", details: [] });
      else await attempt((replacing) => importPlan(store, text, replacing), null);
    });
  }

  function exportFile(): void {
    void run(async () => {
      const outcome = await exportPlan(store);
      if (outcome.ok) downloadPlanFile(outcome.text);
      else if (outcome.code === "nothing_saved")
        setProblem({ summary: "There is no saved plan to export.", details: [] });
      else setProblem({ summary: "The plan could not be exported.", details: [outcome.message] });
    });
  }

  return (
    <main>
      <h1>Meridian</h1>
      {problem !== null && (
        <ProblemAlert problem={problem}>
          {problem.wayOut === "drop_edit" && (
            <>
              <button type="button" onClick={exportDraft}>
                Export my unsaved changes
              </button>
              <button type="button" onClick={() => void loadSaved()}>
                Drop them and load the saved plan
              </button>
            </>
          )}
          {problem.wayOut === "load" && (
            <button type="button" onClick={() => void loadSaved()}>
              Load the saved plan
            </button>
          )}
          {problem.wayOut === "load_and_repair" && (
            <button type="button" onClick={() => void loadSaved(true)}>
              Load the saved plan and look for a new repair
            </button>
          )}
        </ProblemAlert>
      )}
      {screen.kind === "loading" && <p>Loading the saved plan…</p>}
      {screen.kind === "unreadable" && (
        <div role="alert">
          <p>The saved plan could not be loaded. It was not changed.</p>
          <p>{screen.message}</p>
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
          <UnreadablePlan records={records} onChanged={() => void load()} />
        </div>
      )}
      {screen.kind === "ready" && (
        <fieldset disabled={busy}>
          {saved === null || draft === null ? (
            <PasteForm onSubmit={create} />
          ) : (
            <>
              <PlanEditor
                saved={saved}
                draft={draft}
                currentMinute={currentMinute}
                onEdit={changeDraft}
                onSave={saveDraft}
                // Once a newer version is known, going back to the old one would only lead to the next refusal.
                onDiscard={() => (problem?.wayOut === undefined ? setEdit(null) : void loadSaved())}
                repairs={{ desk, undo, releasedPinIds, onReport: report, onApply: apply, onUndo: undoLast }}
              />
              <PlanView plan={saved} />
              <button type="button" onClick={exportFile}>
                Export plan
              </button>
            </>
          )}
          <label htmlFor="plan-file">Import a plan file</label>
          <input id="plan-file" type="file" accept=".json,application/json" onChange={chooseFile} />
        </fieldset>
      )}
      {question !== null && (
        <ReplaceDialog
          stored={question.stored}
          unsavedChanges={pending}
          onReplace={() => void run(() => attempt(question.save, question.stored))}
          // Another tab may have saved the plan that is kept, so what is stored now is loaded.
          // Not over unsaved changes: loading a newer revision would drop them without a word.
          onKeep={() => (pending ? setQuestion(null) : void run(async () => void (await load())))}
        />
      )}
    </main>
  );
}

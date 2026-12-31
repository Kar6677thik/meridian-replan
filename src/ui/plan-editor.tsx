import { useEffect, useState } from "react";
import { hasUnsavedChanges, unsavedTaskIds } from "../application/edit-result.ts";
import { nextDecisions } from "../application/next-decisions.ts";
import type { Minute, Plan } from "../domain/plan.ts";
import { DecisionList } from "./decision-list.tsx";
import type { Act, Change } from "./edit-group.tsx";
import { focusElement, NOW_FIELD_ID, REPAIR_WORK_ID, SAVE_BAR_ID, TASK_EDITOR_ID, timelineTaskId } from "./focus.ts";
import { type RepairActions, RepairPanel } from "./repair-panel.tsx";
import { nameShown } from "./repair-work.ts";
import { AddTaskForm, ResourcesEditor, TimesEditor } from "./session-editor.tsx";
import { sayPlace, TaskEditor } from "./task-editor.tsx";
import { Timeline } from "./timeline.tsx";

const EDITOR_ID = "plan-editor";

export interface PlanEditorProps {
  readonly saved: Plan;
  /** The saved plan with every edit made since. The same object while there is none. */
  readonly draft: Plan;
  /** Minutes since local midnight, now. */
  readonly currentMinute: () => Minute;
  readonly onEdit: (draft: Plan) => void;
  /** Saves the draft as one new revision and returns it, or null after showing why it was refused. */
  readonly onSave: () => Promise<Plan | null>;
  readonly onDiscard: () => void;
  readonly repairs: RepairActions;
}

/** What was last said, and the saved plan it was said about. It is out of date with any other. */
interface Notice {
  readonly text: string;
  readonly about: Plan;
}

/** Edits collect in a draft. Only "Save changes" turns them into a revision, and then into exactly one. */
export function PlanEditor({ saved, draft, currentMinute, onEdit, onSave, onDiscard, repairs }: PlanEditorProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [discards, setDiscards] = useState(0);
  // A new object per request, so asking for the same element twice works, and no later render steals the focus.
  const [focusRequest, setFocusRequest] = useState<{ readonly elementId: string } | null>(null);
  useEffect(() => {
    if (focusRequest !== null) focusElement(focusRequest.elementId);
  }, [focusRequest]);

  const pending = hasUnsavedChanges(saved, draft);
  const selected = draft.tasks.find(({ id }) => id === selectedId);
  // Text that was refused belongs to the draft it was typed for, so the fields start afresh with the next one.
  const fields = `${saved.id}/${saved.revision}/${discards}`;

  const say = (text: string, about = saved): void => setNotice({ text, about });
  const focusOn = (elementId: string): void => setFocusRequest({ elementId });

  const change: Change = (edit) => {
    const result = edit(draft);
    if (!result.ok) return result.message;
    onEdit(result.plan);
    return null;
  };

  const act: Act = (edit, describe) => {
    const result = edit(draft);
    if (!result.ok) {
      say(result.message);
      return result.message;
    }
    onEdit(result.plan);
    const state = hasUnsavedChanges(saved, result.plan) ? "Not saved yet." : "This is what is saved.";
    say(`${describe(result.plan)} ${state}`);
    return null;
  };

  /** Refused text is on screen but not in the draft. Every new revision would silently drop it. */
  function isReady(): boolean {
    const refused = document.querySelector<HTMLElement>(`#${EDITOR_ID} [aria-invalid="true"]`);
    if (refused === null) return true;
    say("Nothing was saved. Correct the marked field first.");
    refused.focus();
    return false;
  }

  async function save(): Promise<void> {
    if (!isReady()) return;
    const next = await onSave();
    if (next === null) return;
    say(`Saved as revision ${next.revision}.`, next);
    focusOn(SAVE_BAR_ID);
  }

  return (
    <div id={EDITOR_ID}>
      <DecisionList
        decisions={nextDecisions(draft)}
        onGo={(taskId) => focusOn(taskId === null ? NOW_FIELD_ID : timelineTaskId(taskId))}
        onRepair={
          pending
            ? null
            : () => {
                if (!isReady()) return;
                repairs.desk.ask(saved, { kind: "repairs", previous: null });
                focusOn(REPAIR_WORK_ID);
              }
        }
      />
      <section id={SAVE_BAR_ID} className={pending ? "save-bar pending" : "save-bar"} aria-label="Saving" tabIndex={-1}>
        <p>
          {pending
            ? `You have unsaved changes. Revision ${saved.revision} is still the saved plan.`
            : `No unsaved changes. Revision ${saved.revision} is saved.`}
        </p>
        <button type="button" disabled={!pending} onClick={() => void save()}>
          Save changes
        </button>
        <button
          type="button"
          disabled={!pending}
          onClick={() => {
            onDiscard();
            setDiscards(discards + 1);
            say("The unsaved changes were discarded.");
            focusOn(SAVE_BAR_ID);
          }}
        >
          Discard changes
        </button>
        <p role="status">{notice?.about === saved ? notice.text : ""}</p>
      </section>
      <RepairPanel
        {...repairs}
        saved={saved}
        pending={pending}
        currentMinute={currentMinute}
        isReady={isReady}
        say={say}
        focusOn={focusOn}
      />
      <Timeline
        plan={draft}
        suggestion={nameShown(repairs.desk.work)}
        unsaved={unsavedTaskIds(saved, draft)}
        selectedId={selected?.id ?? null}
        onSelect={setSelectedId}
        onOpen={(taskId) => {
          setSelectedId(taskId);
          focusOn(TASK_EDITOR_ID);
        }}
        onEdit={(taskId, edit) => {
          // A task that changes rows becomes a new element, which has to be focused again.
          if (act((plan) => edit(plan, taskId), sayPlace(taskId)) === null) focusOn(timelineTaskId(taskId));
        }}
      />
      {selected === undefined ? (
        <p>Choose a task in the timeline to edit it.</p>
      ) : (
        <TaskEditor
          key={`${fields}/${selected.id}`}
          task={selected}
          plan={draft}
          change={change}
          act={act}
          onRemoved={() => focusOn(SAVE_BAR_ID)}
        />
      )}
      <AddTaskForm plan={draft} act={act} onAdded={setSelectedId} />
      <TimesEditor
        key={`times/${fields}`}
        plan={draft}
        act={act}
        change={change}
        savedNow={saved.now}
        currentMinute={currentMinute}
      />
      <ResourcesEditor key={`resources/${fields}`} plan={draft} act={act} change={change} />
    </div>
  );
}

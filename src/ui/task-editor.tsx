import { useId, useState } from "react";
import { clearPlace, moveTask, placeTask, switchBundle } from "../application/edit-places.ts";
import { whyFixed } from "../application/edit-result.ts";
import {
  addBundle,
  addDependency,
  removeBundle,
  removeDependency,
  removeTask,
  renameBundle,
  renameTask,
  setDuration,
  setMandatory,
  setOptional,
} from "../application/edit-tasks.ts";
import type { Plan, Task } from "../domain/plan.ts";
import { clockValue, minuteNear, readNumber } from "./clock-field.ts";
import { describeBundle, describePlace } from "./describe-plan.ts";
import { DraftField } from "./draft-field.tsx";
import { type Act, type Change, EditGroup } from "./edit-group.tsx";
import { TASK_EDITOR_ID } from "./focus.ts";
import { RecordGroup } from "./record-group.tsx";
import { LARGE_STEP_MINUTES, SMALL_STEP_MINUTES, togglePin } from "./timeline-keys.ts";

export interface TaskEditorProps {
  readonly task: Task;
  readonly plan: Plan;
  readonly change: Change;
  readonly act: Act;
  readonly onRemoved: () => void;
}

interface GroupProps {
  readonly task: Task;
  readonly plan: Plan;
  readonly act: Act;
}

/** Everything that can be changed about one task. Each change goes to the draft at once. */
export function TaskEditor({ task, plan, change, act, onRemoved }: TaskEditorProps) {
  return (
    <section aria-labelledby={TASK_EDITOR_ID}>
      <h2 id={TASK_EDITOR_ID} tabIndex={-1}>
        Edit “{task.title}”
      </h2>
      <PlaceGroup task={task} plan={plan} act={act} change={change} />
      <fieldset className="group">
        <legend>Details</legend>
        <DraftField
          label="Title"
          type="text"
          value={task.title}
          commit={(text) => change((draft) => renameTask(draft, task.id, text))}
        />
        <DraftField
          label={task.status === "running" ? "Expected minutes in total" : "Minutes"}
          type="number"
          value={String(task.durationMinutes)}
          disabled={task.status === "finished"}
          commit={(text) => change((draft) => setDuration(draft, task.id, readNumber(text)))}
        />
        <WorthField task={task} change={change} />
      </fieldset>
      <AlternativesGroup task={task} plan={plan} act={act} change={change} />
      <DependenciesGroup task={task} plan={plan} act={act} />
      <RecordGroup task={task} plan={plan} act={act} />
      <EditGroup legend="Remove" act={act}>
        {(actHere) => (
          <button
            type="button"
            onClick={() => {
              const waiting = plan.tasks.filter(({ predecessorIds }) => predecessorIds.includes(task.id));
              const names = waiting.map(({ title }) => title).join(", ");
              const words = `${task.title}: removed.${waiting.length === 0 ? "" : ` No longer waiting for it: ${names}.`}`;
              const refused = actHere(
                (draft) => removeTask(draft, task.id),
                () => words,
              );
              if (refused === null) onRemoved();
            }}
          >
            Remove this task
          </button>
        )}
      </EditGroup>
    </section>
  );
}

/** What to say once a task has a new place. */
export function sayPlace(taskId: string): (plan: Plan) => string {
  return (plan) => {
    const task = plan.tasks.find(({ id }) => id === taskId);
    return task === undefined ? "" : `${task.title}: ${describePlace(task, plan)}.`;
  };
}

function PlaceGroup({ task, plan, act, change }: GroupProps & { readonly change: Change }) {
  const bundleField = useId();
  const { assignment, bundles } = task;
  const fixed = whyFixed(task);
  const bundleId = assignment?.bundleId ?? bundles[0]?.id ?? "";
  const say = sayPlace(task.id);
  const steps = [
    [-LARGE_STEP_MINUTES, "5 minutes earlier"],
    [-SMALL_STEP_MINUTES, "1 minute earlier"],
    [SMALL_STEP_MINUTES, "1 minute later"],
    [LARGE_STEP_MINUTES, "5 minutes later"],
  ] as const;
  return (
    <EditGroup legend="Place" act={act}>
      {(actHere) => (
        <>
          <p>Current place: {describePlace(task, plan)}</p>
          <DraftField
            label="Start"
            type="time"
            value={assignment === null ? "" : clockValue(assignment.start)}
            disabled={fixed !== null}
            commit={(text) =>
              change((draft) => placeTask(draft, task.id, { start: minuteNear(text, draft.now), bundleId }))
            }
          />
          <div className="field">
            <label htmlFor={bundleField}>Done by</label>
            <select
              id={bundleField}
              value={bundleId}
              disabled={fixed !== null || assignment === null}
              onChange={(event) => {
                if (assignment === null) return;
                const place = { start: assignment.start, bundleId: event.target.value };
                actHere((draft) => placeTask(draft, task.id, place), say);
              }}
            >
              {bundles.map((bundle) => (
                <option key={bundle.id} value={bundle.id}>
                  {describeBundle(bundle, plan)}
                </option>
              ))}
            </select>
          </div>
          <div className="buttons">
            {steps.map(([minutes, label]) => (
              <button
                key={minutes}
                type="button"
                onClick={() => actHere((draft) => moveTask(draft, task.id, minutes), say)}
              >
                {label}
              </button>
            ))}
            <button type="button" onClick={() => actHere((draft) => switchBundle(draft, task.id), say)}>
              Next alternative
            </button>
            <button type="button" onClick={() => actHere((draft) => togglePin(draft, task.id), say)}>
              {task.status === "pinned" ? "Unpin" : "Pin"}
            </button>
            <button type="button" onClick={() => actHere((draft) => clearPlace(draft, task.id), say)}>
              Take its time away
            </button>
          </div>
        </>
      )}
    </EditGroup>
  );
}

/** A task only becomes optional once it has a worth, so nothing is ever rated by a default nobody chose. */
function WorthField({ task, change }: { readonly task: Task; readonly change: Change }) {
  const checkbox = useId();
  const [undecided, setUndecided] = useState(false);
  const optional = !task.mandatory || undecided;
  return (
    <>
      <div className="choice">
        <input
          id={checkbox}
          type="checkbox"
          checked={optional}
          onChange={(event) => {
            setUndecided(event.target.checked);
            if (!event.target.checked) change((draft) => setMandatory(draft, task.id));
          }}
        />
        <label htmlFor={checkbox}>May be left out</label>
      </div>
      {optional && (
        <DraftField
          label="Worth"
          type="number"
          value={task.value === null ? "" : String(task.value)}
          problem={task.mandatory ? `Say what "${task.title}" is worth. Until then it must be done.` : null}
          commit={(text) => change((draft) => setOptional(draft, task.id, readNumber(text)))}
        />
      )}
    </>
  );
}

function AlternativesGroup({ task, plan, act, change }: GroupProps & { readonly change: Change }) {
  const prefix = useId();
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const names = (draft: Plan): string => {
    const bundles = draft.tasks.find(({ id }) => id === task.id)?.bundles ?? [];
    return `${task.title}: can be done by ${bundles.map((bundle) => describeBundle(bundle, draft)).join(" or ")}.`;
  };
  return (
    <EditGroup legend="Who can do it" act={act}>
      {(actHere) => (
        <>
          <ul>
            {task.bundles.map((bundle, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the id is what is being edited, and the order never changes
              <li key={index}>
                <p>{describeBundle(bundle, plan)}</p>
                <DraftField
                  label={`Short name of alternative ${index + 1}`}
                  type="text"
                  value={bundle.id}
                  commit={(text) => change((draft) => renameBundle(draft, task.id, bundle.id, text))}
                />
                <button
                  type="button"
                  aria-label={`Remove alternative ${index + 1}, ${describeBundle(bundle, plan)}`}
                  onClick={() => actHere((draft) => removeBundle(draft, task.id, bundle.id), names)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <p id={`${prefix}-help`}>Another alternative needs all of these together:</p>
          {plan.resources.map(({ id, name }, index) => (
            <div className="choice" key={id}>
              <input
                id={`${prefix}-${index}`}
                type="checkbox"
                aria-describedby={`${prefix}-help`}
                checked={chosen.includes(id)}
                onChange={(event) =>
                  setChosen(event.target.checked ? [...chosen, id] : chosen.filter((other) => other !== id))
                }
              />
              <label htmlFor={`${prefix}-${index}`}>{name}</label>
            </div>
          ))}
          <button
            type="button"
            onClick={() => {
              // In the plan's order, whatever order the boxes were ticked in.
              const resourceIds = plan.resources.map(({ id }) => id).filter((id) => chosen.includes(id));
              if (actHere((draft) => addBundle(draft, task.id, resourceIds), names) === null) setChosen([]);
            }}
          >
            Add alternative
          </button>
        </>
      )}
    </EditGroup>
  );
}

function DependenciesGroup({ task, plan, act }: GroupProps) {
  const prefix = useId();
  const others = plan.tasks.filter(({ id }) => id !== task.id);
  const say = (draft: Plan): string => {
    const before = draft.tasks.find(({ id }) => id === task.id)?.predecessorIds ?? [];
    const titles = draft.tasks.filter(({ id }) => before.includes(id)).map(({ title }) => title);
    return `${task.title}: waits for ${titles.length === 0 ? "nothing" : titles.join(", ")}.`;
  };
  return (
    <EditGroup legend="Waits for" act={act}>
      {(actHere) =>
        others.length === 0 ? (
          <p>There is no other task.</p>
        ) : (
          others.map(({ id, title }, index) => (
            <div className="choice" key={id}>
              <input
                id={`${prefix}-${index}`}
                type="checkbox"
                checked={task.predecessorIds.includes(id)}
                onChange={(event) => {
                  const edit = event.target.checked ? addDependency : removeDependency;
                  actHere((draft) => edit(draft, task.id, id), say);
                }}
              />
              <label htmlFor={`${prefix}-${index}`}>{title}</label>
            </div>
          ))
        )
      }
    </EditGroup>
  );
}

import { type FormEvent, useId, useState } from "react";
import {
  addResource,
  blockTime,
  removeResource,
  renameResource,
  setDeadline,
  unblockTime,
  updateNow,
} from "../application/edit-session.ts";
import { addTask } from "../application/edit-tasks.ts";
import type { Interval, Minute, Plan, Resource } from "../domain/plan.ts";
import { clockValue, laterMinute, minuteAtClock, minuteNear, readClock, readNumber } from "./clock-field.ts";
import { clockTime } from "./describe-plan.ts";
import { DraftField } from "./draft-field.tsx";
import { type Act, type Change, EditGroup } from "./edit-group.tsx";
import { NOW_FIELD_ID } from "./focus.ts";

const DEFAULT_TASK_MINUTES = "15";

interface EditorProps {
  readonly plan: Plan;
  readonly act: Act;
}

export interface TimesEditorProps extends EditorProps {
  readonly change: Change;
  /** The current time of the saved plan. A half-typed time must not decide which day the next digit means. */
  readonly savedNow: Minute;
  readonly currentMinute: () => Minute;
}

export function TimesEditor({ plan, act, change, savedNow, currentMinute }: TimesEditorProps) {
  return (
    <section aria-labelledby="times-heading">
      <h2 id="times-heading">Times</h2>
      <EditGroup legend="Session" act={act}>
        {(actHere) => (
          <>
            <DraftField
              id={NOW_FIELD_ID}
              label="Current time"
              type="time"
              value={clockValue(plan.now)}
              commit={(text) => change((draft) => updateNow(draft, laterMinute(readClock(text), savedNow)))}
            />
            <button
              type="button"
              onClick={() =>
                actHere(
                  (draft) => updateNow(draft, laterMinute(currentMinute(), savedNow)),
                  ({ now }) => `Current time: ${clockTime(now)}.`,
                )
              }
            >
              Use the clock
            </button>
            <DraftField
              label="Deadline"
              type="time"
              value={clockValue(plan.deadline)}
              commit={(text) => change((draft) => setDeadline(draft, minuteAtClock(readClock(text), draft.now)))}
            />
          </>
        )}
      </EditGroup>
    </section>
  );
}

export function AddTaskForm({ plan, act, onAdded }: EditorProps & { readonly onAdded: (taskId: string) => void }) {
  const prefix = useId();
  const [title, setTitle] = useState("");
  const [minutes, setMinutes] = useState(DEFAULT_TASK_MINUTES);
  const [chosen, setChosen] = useState("");
  // The chosen resource may have been removed since.
  const resourceId = plan.resources.some(({ id }) => id === chosen) ? chosen : (plan.resources[0]?.id ?? "");

  function submit(event: FormEvent, actHere: Act): void {
    event.preventDefault();
    let added = "";
    const refused = actHere(
      (draft) => addTask(draft, { title, durationMinutes: readNumber(minutes), resourceIds: [resourceId] }),
      (draft) => {
        const task = draft.tasks.at(-1);
        added = task?.id ?? "";
        return `${task?.title}: added without a time.`;
      },
    );
    if (refused !== null) return;
    setTitle("");
    onAdded(added);
  }

  return (
    <EditGroup legend="Add a task" act={act}>
      {(actHere) => (
        <form noValidate onSubmit={(event) => submit(event, actHere)}>
          <div className="field">
            <label htmlFor={`${prefix}-title`}>Title of the new task</label>
            <input id={`${prefix}-title`} value={title} onChange={(event) => setTitle(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={`${prefix}-minutes`}>Its minutes</label>
            <input
              id={`${prefix}-minutes`}
              type="number"
              value={minutes}
              onChange={(event) => setMinutes(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${prefix}-resource`}>Its resource</label>
            <select id={`${prefix}-resource`} value={resourceId} onChange={(event) => setChosen(event.target.value)}>
              {plan.resources.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <button type="submit">Add task</button>
        </form>
      )}
    </EditGroup>
  );
}

export function ResourcesEditor({ plan, act, change }: EditorProps & { readonly change: Change }) {
  const field = useId();
  const [name, setName] = useState("");
  return (
    <section aria-labelledby="resources-heading">
      <h2 id="resources-heading">Resources</h2>
      {plan.resources.map((resource) => (
        <ResourceEditor key={resource.id} resource={resource} plan={plan} act={act} change={change} />
      ))}
      <EditGroup legend="Add a resource" act={act}>
        {(actHere) => (
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const refused = actHere(
                (draft) => addResource(draft, name),
                () => `${name.trim()}: added.`,
              );
              if (refused === null) setName("");
            }}
          >
            <div className="field">
              <label htmlFor={field}>Name of the new resource</label>
              <input id={field} value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            <button type="submit">Add resource</button>
          </form>
        )}
      </EditGroup>
    </section>
  );
}

function ResourceEditor({
  resource,
  plan,
  act,
  change,
}: EditorProps & { readonly resource: Resource; readonly change: Change }) {
  const prefix = useId();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const { id, name, blocked } = resource;
  const words = ({ start, end }: Interval): string => `${clockTime(start)} to ${clockTime(end)}`;

  return (
    <EditGroup legend={name} act={act}>
      {(actHere) => (
        <>
          <DraftField
            label="Name"
            type="text"
            value={name}
            commit={(text) => change((draft) => renameResource(draft, id, text))}
          />
          {blocked.length > 0 && (
            <ul>
              {blocked.map((interval) => (
                <li key={words(interval)}>
                  Unavailable {words(interval)}{" "}
                  <button
                    type="button"
                    aria-label={`Make ${name} available again ${words(interval)}`}
                    onClick={() =>
                      actHere(
                        (draft) => unblockTime(draft, id, interval),
                        () => `${name}: available again ${words(interval)}.`,
                      )
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const interval = { start: minuteNear(from, plan.now), end: minuteNear(to, plan.now) };
              const refused = actHere(
                (draft) => blockTime(draft, id, interval),
                () => `${name}: unavailable ${words(interval)}.`,
              );
              if (refused !== null) return;
              setFrom("");
              setTo("");
            }}
          >
            <div className="field">
              <label htmlFor={`${prefix}-from`}>Unavailable from</label>
              <input id={`${prefix}-from`} type="time" value={from} onChange={(event) => setFrom(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor={`${prefix}-to`}>Unavailable until</label>
              <input id={`${prefix}-to`} type="time" value={to} onChange={(event) => setTo(event.target.value)} />
            </div>
            <button type="submit">Block this time</button>
          </form>
          <button
            type="button"
            onClick={() =>
              actHere(
                (draft) => removeResource(draft, id),
                () => `${name}: removed.`,
              )
            }
          >
            Remove this resource
          </button>
        </>
      )}
    </EditGroup>
  );
}

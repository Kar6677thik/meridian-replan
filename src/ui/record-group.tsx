import { useId, useState } from "react";
import { markNotStarted, recordFinished, recordRunning } from "../application/edit-places.ts";
import type { Plan, Task } from "../domain/plan.ts";
import { hasStarted } from "../domain/schedule.ts";
import { clockValue, minuteNear } from "./clock-field.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { describeBundle, describePlace } from "./describe-plan.ts";
import { type Act, EditGroup } from "./edit-group.tsx";

export interface RecordGroupProps {
  readonly task: Task;
  readonly plan: Plan;
  readonly act: Act;
}

/** Records what really happened. The fields suggest the planned start and the current time. */
export function RecordGroup({ task, plan, act }: RecordGroupProps) {
  const prefix = useId();
  const [typedStart, setTypedStart] = useState<string | null>(null);
  const [typedEnd, setTypedEnd] = useState<string | null>(null);
  const [chosenBundle, setChosenBundle] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);

  const planned = task.assignment;
  const start = typedStart ?? clockValue(planned === null ? plan.now : Math.min(planned.start, plan.now));
  const end = typedEnd ?? clockValue(plan.now);
  const bundleId = chosenBundle ?? planned?.bundleId ?? task.bundles[0]?.id ?? "";
  const place = { start: minuteNear(start, plan.now), bundleId };
  const say = (draft: Plan): string => {
    const recorded = draft.tasks.find(({ id }) => id === task.id) ?? task;
    return `${recorded.title}: ${describePlace(recorded, draft)}.`;
  };

  return (
    <EditGroup legend="Record what happened" act={act}>
      {(actHere) => (
        <>
          <div className="field">
            <label htmlFor={`${prefix}-start`}>Really started at</label>
            <input
              id={`${prefix}-start`}
              type="time"
              value={start}
              onChange={(event) => setTypedStart(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${prefix}-end`}>Really ended at</label>
            <input id={`${prefix}-end`} type="time" value={end} onChange={(event) => setTypedEnd(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={`${prefix}-bundle`}>Really done by</label>
            <select id={`${prefix}-bundle`} value={bundleId} onChange={(event) => setChosenBundle(event.target.value)}>
              {task.bundles.map((bundle) => (
                <option key={bundle.id} value={bundle.id}>
                  {describeBundle(bundle, plan)}
                </option>
              ))}
            </select>
          </div>
          <div className="buttons">
            <button type="button" onClick={() => actHere((draft) => recordRunning(draft, task.id, place), say)}>
              It is running
            </button>
            <button
              type="button"
              onClick={() => actHere((draft) => recordFinished(draft, task.id, place, minuteNear(end, draft.now)), say)}
            >
              It is finished
            </button>
            {hasStarted(task) && (
              <button type="button" onClick={() => setIsAsking(true)}>
                It has not started after all…
              </button>
            )}
          </div>
          {isAsking && (
            <ConfirmDialog
              question="Was this start recorded by mistake?"
              keep="Keep the record"
              confirm="Take the record back"
              onKeep={() => setIsAsking(false)}
              onConfirm={() => {
                setIsAsking(false);
                actHere((draft) => markNotStarted(draft, task.id), say);
              }}
            >
              <p>
                “{task.title}” is recorded: {describePlace(task, plan)}. Take this back only if it is wrong. The task
                then has no time. Work that really started stays recorded, however late it is.
              </p>
            </ConfirmDialog>
          )}
        </>
      )}
    </EditGroup>
  );
}

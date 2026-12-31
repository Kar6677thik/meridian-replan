import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { RecordDelayOutcome } from "../application/record-delay.ts";
import type { DelayError, DelayReport, PinInTheWay } from "../domain/delay.ts";
import type { Minute, Plan, Task } from "../domain/plan.ts";
import { clockValue, laterMinute, minuteAtClock, readClock, readNumber } from "./clock-field.ts";
import { describePlace } from "./describe-plan.ts";
import { FieldError } from "./draft-field.tsx";

const DEFAULT_LATE_MINUTES = "15";

export interface ReportFormProps {
  /** The saved plan that the report is about. */
  readonly plan: Plan;
  readonly currentMinute: () => Minute;
  readonly onReport: (report: DelayReport) => Promise<RecordDelayOutcome | null>;
  readonly onRecorded: () => void;
}

/** Asks what is late, or only what time it is. The answer is recorded as fact before anything is suggested. */
export function ReportForm({ plan, currentMinute, onReport, onRecorded }: ReportFormProps) {
  const prefix = useId();
  const form = useRef<HTMLFormElement>(null);
  const running = plan.tasks.filter(({ status }) => status === "running");
  const [now, setNow] = useState(() => clockValue(suggestNow(plan, currentMinute())));
  // With one running task there is no doubt about which one is meant.
  const [lateIds, setLateIds] = useState<readonly string[]>(running.length === 1 ? running.map(({ id }) => id) : []);
  const [minutes, setMinutes] = useState<Readonly<Record<string, string>>>({});
  const [releasedPinIds, setReleasedPinIds] = useState<readonly string[]>([]);
  const [errors, setErrors] = useState<readonly DelayError[]>([]);
  const [pins, setPins] = useState<readonly PinInTheWay[]>([]);

  useEffect(() => {
    if (errors.length === 0 && pins.length === 0) return;
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"], .pins-in-the-way')?.focus();
  }, [errors, pins]);

  const minutesOf = (taskId: string): string => minutes[taskId] ?? DEFAULT_LATE_MINUTES;

  /** A changed report is a new one: what was refused, and which pins were given up for it, no longer counts. */
  function startOver(): void {
    setReleasedPinIds([]);
    setErrors([]);
    setPins([]);
  }

  async function submit(released: readonly string[]): Promise<void> {
    setReleasedPinIds(released);
    const outcome = await onReport({
      now: laterMinute(readClock(now), plan.now),
      late: lateIds.map((taskId) => ({ taskId, minutes: readNumber(minutesOf(taskId)) })),
      releasedPinIds: released,
    });
    if (outcome === null) return;
    if (outcome.ok) onRecorded();
    else {
      setErrors(outcome.code === "invalid_report" ? outcome.errors : []);
      setPins(outcome.code === "pins_in_the_way" ? outcome.pins : []);
    }
  }

  const errorOf = (taskId: string | null): string | null => {
    const messages = errors
      .filter((error) => error.taskId === taskId)
      .map(({ code, message }) => (code === "invalid_time" ? "Say what time it is now." : message));
    return messages.length === 0 ? null : messages.join(" ");
  };

  return (
    <form
      ref={form}
      noValidate
      className="report"
      aria-labelledby={`${prefix}-heading`}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void submit(releasedPinIds);
      }}
    >
      <h3 id={`${prefix}-heading`}>What happened?</h3>
      <p>This is recorded as fact and saved first. Repairs are only suggested after that.</p>
      <div className="field">
        <label htmlFor={`${prefix}-now`}>It is now</label>
        <input
          id={`${prefix}-now`}
          type="time"
          value={now}
          aria-invalid={errorOf(null) !== null}
          aria-describedby={`${prefix}-now-error`}
          onChange={(event) => {
            setNow(event.target.value);
            startOver();
          }}
        />
        <FieldError id={`${prefix}-now-error`} message={errorOf(null)} />
      </div>
      {running.length === 0 ? (
        <p>
          No task is recorded as running, and only running work can be late. You can record that time has passed. If a
          task has started, record that first: choose it in the timeline, press “It is running” and save.
        </p>
      ) : (
        <fieldset className="late-tasks">
          <legend>Which running task is late? Tick none if only time has passed.</legend>
          {running.map((task, index) => (
            <LateTaskField
              key={task.id}
              id={`${prefix}-${index}`}
              task={task}
              plan={plan}
              isLate={lateIds.includes(task.id)}
              minutes={minutesOf(task.id)}
              error={errorOf(task.id)}
              onLate={(isLate) => {
                setLateIds(isLate ? [...lateIds, task.id] : lateIds.filter((id) => id !== task.id));
                startOver();
              }}
              onMinutes={(text) => {
                setMinutes({ ...minutes, [task.id]: text });
                startOver();
              }}
            />
          ))}
        </fieldset>
      )}
      {pins.length > 0 && (
        <PinsInTheWay pins={pins} plan={plan} onRelease={(taskId) => void submit([...releasedPinIds, taskId])} />
      )}
      <button type="submit">Record it and look for a repair</button>
    </form>
  );
}

interface LateTaskFieldProps {
  readonly id: string;
  readonly task: Task;
  readonly plan: Plan;
  readonly isLate: boolean;
  readonly minutes: string;
  readonly error: string | null;
  readonly onLate: (isLate: boolean) => void;
  readonly onMinutes: (text: string) => void;
}

function LateTaskField({ id, task, plan, isLate, minutes, error, onLate, onMinutes }: LateTaskFieldProps) {
  return (
    <div>
      <div className="choice">
        <input
          id={`${id}-late`}
          type="checkbox"
          checked={isLate}
          aria-describedby={`${id}-place ${id}-error`}
          onChange={(event) => onLate(event.target.checked)}
        />
        <label htmlFor={`${id}-late`}>“{task.title}” is late</label>
      </div>
      <p id={`${id}-place`}>Expected so far: {describePlace(task, plan)}</p>
      {isLate && (
        <div className="field">
          <label htmlFor={`${id}-minutes`}>Minutes late for “{task.title}”</label>
          <input
            id={`${id}-minutes`}
            type="number"
            value={minutes}
            aria-invalid={error !== null}
            aria-describedby={`${id}-error`}
            onChange={(event) => onMinutes(event.target.value)}
          />
        </div>
      )}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

interface PinsInTheWayProps {
  readonly pins: readonly PinInTheWay[];
  readonly plan: Plan;
  readonly onRelease: (taskId: string) => void;
}

/** One button for each pin, because giving up one says nothing about the others. */
function PinsInTheWay({ pins, plan, onRelease }: PinsInTheWayProps) {
  const pinnedIds = [...new Set(pins.map(({ pinnedTaskId }) => pinnedTaskId))];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot take the focus that announces it
    <div className="pins-in-the-way" role="group" aria-label="Pins in the way" tabIndex={-1}>
      <p>Nothing was recorded yet, because the late work runs into a pin:</p>
      <ul>
        {pins.map(({ pinnedTaskId, runningTaskId, message }) => (
          <li key={JSON.stringify([pinnedTaskId, runningTaskId])}>{message}</li>
        ))}
      </ul>
      <p>
        A released task keeps its place for now, but a repair may move it. Undoing the repair does not pin it again.
      </p>
      {pinnedIds.map((taskId) => (
        <button key={taskId} type="button" onClick={() => onRelease(taskId)}>
          Release the pin on “{plan.tasks.find(({ id }) => id === taskId)?.title ?? taskId}” and continue
        </button>
      ))}
    </div>
  );
}

/** The clock, if it can be the time of this session. An imported plan may be about another hour. */
function suggestNow(plan: Plan, clock: Minute): Minute {
  const next = minuteAtClock(clock, plan.now);
  return next <= plan.deadline ? next : plan.now;
}

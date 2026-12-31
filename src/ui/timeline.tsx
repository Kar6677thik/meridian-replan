import type { KeyboardEvent, ReactNode } from "react";
import type { EditResult } from "../application/edit-result.ts";
import type { RepairProposal } from "../application/repair-preview.ts";
import type { Interval, Minute, Plan, Task } from "../domain/plan.ts";
import { clockValue } from "./clock-field.ts";
import { clockTime, describePlace } from "./describe-plan.ts";
import { focusElement, timelineTaskId } from "./focus.ts";
import {
  dayBoundaries,
  focusOrder,
  layOutTimeline,
  percentAt,
  spanOf,
  suggestedTasks,
  type TimelineBlock,
  type TimelineRow,
  tickMinutes,
  timelineRange,
} from "./timeline-geometry.ts";
import { commandFor, focusTarget } from "./timeline-keys.ts";

/** Wide enough to read a 15-minute task. A longer session scrolls sideways. */
const REM_PER_MINUTE = 0.4;
const LANE_REM = 3.25;
const HALFWAY_PERCENT = 50;
const KEY_SHORTCUTS =
  "ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight ArrowUp ArrowDown Home End B P Delete Enter";

/** A proposal to draw next to the plan, and what the page calls it. */
export interface Suggestion {
  readonly name: string;
  readonly proposal: RepairProposal;
}

export interface TimelineProps {
  readonly plan: Plan;
  readonly suggestion: Suggestion | null;
  /** Tasks that differ from the saved plan. They must never look like a saved commitment. */
  readonly unsaved: ReadonlySet<string>;
  readonly selectedId: string | null;
  readonly onSelect: (taskId: string) => void;
  readonly onOpen: (taskId: string) => void;
  readonly onEdit: (taskId: string, edit: (plan: Plan, taskId: string) => EditResult) => void;
}

/** One row per resource. The tasks are one tab stop, and arrow keys go from task to task. */
export function Timeline({ plan, suggestion, unsaved, selectedId, onSelect, onOpen, onEdit }: TimelineProps) {
  const layout = layOutTimeline(plan);
  const suggested = suggestion === null ? [] : suggestedTasks(plan, suggestion.proposal.changes);
  const suggestedRows = layOutTimeline({ ...plan, tasks: suggested }).rows;
  const newDeadline = suggestion?.proposal.newDeadline ?? null;
  // Wide enough for both, so that nothing sticks out of the picture.
  const range = timelineRange({
    ...plan,
    deadline: Math.max(plan.deadline, newDeadline ?? plan.deadline),
    tasks: [...plan.tasks, ...suggested],
  });
  const order = focusOrder(layout);
  const tabStop = selectedId !== null && order.includes(selectedId) ? selectedId : order[0];

  function handleKey(event: KeyboardEvent, taskId: string): void {
    const command = commandFor(event);
    if (command === null) return;
    event.preventDefault();
    if (command.kind === "edit") onEdit(taskId, command.edit);
    if (command.kind === "open") onOpen(taskId);
    if (command.kind === "focus") {
      const target = focusTarget(order, taskId, command.to);
      if (target !== undefined) focusElement(timelineTaskId(target));
    }
  }

  const taskButton = (task: Task, place: TimelineBlock | null) => {
    const isUnsaved = unsaved.has(task.id);
    return (
      <button
        key={task.id}
        id={timelineTaskId(task.id)}
        type="button"
        className={blockClass(task, isUnsaved)}
        style={place === null ? undefined : blockStyle(range, place)}
        tabIndex={task.id === tabStop ? 0 : -1}
        aria-label={`${task.title}, ${describePlace(task, plan)}${isUnsaved ? ", not saved" : ""}`}
        aria-current={task.id === selectedId}
        aria-keyshortcuts={KEY_SHORTCUTS}
        onFocus={() => onSelect(task.id)}
        // Not every browser focuses a button that is clicked.
        onClick={(event) => event.currentTarget.focus()}
        onKeyDown={(event) => handleKey(event, task.id)}
      >
        <BlockText task={task} isUnsaved={isUnsaved} />
      </button>
    );
  };

  const taskCopy = (block: TimelineBlock) => {
    const { task } = block;
    const isUnsaved = unsaved.has(task.id);
    return (
      <button
        key={task.id}
        type="button"
        className={blockClass(task, isUnsaved)}
        style={blockStyle(range, block)}
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => focusElement(timelineTaskId(task.id))}
      >
        <BlockText task={task} isUnsaved={isUnsaved} />
      </button>
    );
  };

  return (
    <section aria-labelledby="timeline-heading">
      <h2 id="timeline-heading">Timeline</h2>
      <p id="timeline-help">
        Choose a task with <kbd>↑</kbd> <kbd>↓</kbd> <kbd>Home</kbd> <kbd>End</kbd>. Move it by a minute with{" "}
        <kbd>←</kbd> <kbd>→</kbd>, and by five with <kbd>Shift</kbd>. <kbd>B</kbd> changes who does it, <kbd>P</kbd>{" "}
        pins or unpins it, <kbd>Delete</kbd> takes its time away and <kbd>Enter</kbd> opens it for editing. The same
        actions are buttons below. Dashed tasks are not saved yet.
      </p>
      {suggestion !== null && <SuggestionNote {...suggestion} />}
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would announce a form where there is none */}
      <div className="timeline" role="group" aria-labelledby="timeline-heading" aria-describedby="timeline-help">
        <div style={{ minWidth: `${(range.end - range.start) * REM_PER_MINUTE}rem` }}>
          <Axis plan={plan} range={range} newDeadline={newDeadline} />
          {layout.rows.map((row, index) => {
            const ghosts = suggestedRows[index]?.blocks ?? [];
            // Below the plan's own lanes, so that a suggestion never covers what is saved.
            const laneCount = row.laneCount + (ghosts.length === 0 ? 0 : (suggestedRows[index]?.laneCount ?? 0));
            return (
              <ResourceRow key={row.resource.id} row={{ ...row, laneCount }} plan={plan} range={range}>
                {row.blocks.map((block) => (block.primary ? taskButton(block.task, block) : taskCopy(block)))}
                {ghosts.map((block) => (
                  <span
                    key={`suggested-${block.task.id}`}
                    className="ghost"
                    style={blockStyle(range, { ...block, lane: row.laneCount + block.lane })}
                  >
                    <span className="block-title">{block.task.title}</span>
                    <span className="block-notes">{clockValue(block.occupied.start)} · suggested</span>
                  </span>
                ))}
              </ResourceRow>
            );
          })}
          {layout.unplaced.length > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: a fieldset would announce a form where there is none
            <div className="timeline-row" role="group" aria-label="No time yet">
              <span className="row-name">No time yet</span>
              <div className="unplaced">{layout.unplaced.map((task) => taskButton(task, null))}</div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** Says in words what the dotted blocks are, and what they cannot show: tasks that would lose their place. */
function SuggestionNote({ name, proposal }: Suggestion) {
  const leftOut = proposal.changes.filter(({ kind }) => kind === "left_out").map(({ title }) => `“${title}”`);
  return (
    <p className="suggestion-note">
      Dotted blocks show {name}. They are a suggestion and not saved.
      {proposal.newDeadline !== null && ` It needs the deadline to move to ${clockTime(proposal.newDeadline)}.`}
      {leftOut.length > 0 && ` It would leave out ${leftOut.join(", ")}.`}
      {proposal.changes.length === 0 && " It changes no place, so there are none."}
    </p>
  );
}

function BlockText({ task, isUnsaved }: { readonly task: Task; readonly isUnsaved: boolean }) {
  const notes = [
    task.assignment === null ? `${task.durationMinutes} min` : clockValue(task.assignment.start),
    ...(task.status === "planned" ? [] : [task.status]),
    ...(isUnsaved ? ["not saved"] : []),
  ];
  return (
    <>
      <span className="block-title">{task.title}</span>
      <span className="block-notes">{notes.join(" · ")}</span>
    </>
  );
}

interface AxisProps {
  readonly plan: Plan;
  readonly range: Interval;
}

/** Each marker has a line of its own, because now, midnight and the deadline can be minutes apart. */
function Axis({ plan, range, newDeadline }: AxisProps & { readonly newDeadline: Minute | null }) {
  const markers = [
    { minute: plan.now, label: `Now ${clockTime(plan.now)}`, kind: "now" },
    ...dayBoundaries(range).map(({ minute, label }) => ({ minute, label, kind: "midnight" })),
    { minute: plan.deadline, label: `Deadline ${clockTime(plan.deadline)}`, kind: "deadline" },
    ...(newDeadline === null
      ? []
      : [{ minute: newDeadline, label: `Suggested deadline ${clockTime(newDeadline)}`, kind: "suggested" }]),
  ];
  return (
    <div className="timeline-row">
      <span className="row-name" />
      <div className="axis">
        {markers.map(({ minute, label, kind }) => {
          const left = percentAt(range, minute);
          // On the far half the text ends at its minute, so it does not run out of the picture.
          const side = left > HALFWAY_PERCENT ? " before" : "";
          return (
            <div key={label} className="axis-line">
              <span className={`mark ${kind}${side}`} style={{ left: `${left}%` }}>
                {label}
              </span>
            </div>
          );
        })}
        <div className="axis-line" aria-hidden="true">
          {tickMinutes(range).map((minute) => (
            <span key={minute} className="tick" style={{ left: `${percentAt(range, minute)}%` }}>
              {clockValue(minute)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

interface ResourceRowProps extends AxisProps {
  readonly row: TimelineRow;
  readonly children: ReactNode;
}

function ResourceRow({ row: { resource, laneCount }, plan, range, children }: ResourceRowProps) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would announce a form where there is none
    <div className="timeline-row" role="group" aria-label={resource.name}>
      <span className="row-name">{resource.name}</span>
      <div className="track" style={{ height: `${laneCount * LANE_REM}rem` }}>
        {resource.blocked
          .filter(({ start, end }) => start < range.end && range.start < end)
          .map((interval) => {
            const { left, width } = spanOf(range, interval);
            return (
              <span
                key={`${interval.start}-${interval.end}`}
                className="blocked"
                style={{ left: `${left}%`, width: `${width}%` }}
              >
                <span className="visually-hidden">
                  Unavailable from {clockTime(interval.start)} to {clockTime(interval.end)}
                </span>
              </span>
            );
          })}
        {dayBoundaries(range).map(({ minute }) => (
          <span key={minute} className="line midnight" style={{ left: `${percentAt(range, minute)}%` }} />
        ))}
        <span className="line now" style={{ left: `${percentAt(range, plan.now)}%` }} />
        <span className="line deadline" style={{ left: `${percentAt(range, plan.deadline)}%` }} />
        {children}
      </div>
    </div>
  );
}

function blockClass({ status }: Task, isUnsaved: boolean): string {
  return `block ${status}${isUnsaved ? " unsaved" : ""}`;
}

function blockStyle(range: Interval, { occupied, lane }: TimelineBlock) {
  const { left, width } = spanOf(range, occupied);
  return { left: `${left}%`, width: `${width}%`, top: `${lane * LANE_REM}rem` };
}

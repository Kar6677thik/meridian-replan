import { type Bundle, MINUTES_PER_DAY, type Minute, type Plan, type Task, type TaskStatus } from "../domain/plan.ts";
import { clockValue } from "./clock-field.ts";

const START_WORDS: Readonly<Record<TaskStatus, string>> = {
  planned: "planned for",
  pinned: "pinned to",
  running: "running since",
  finished: "finished, started at",
};

/** A plan minute as clock time. A later day is named, so 00:10 is never taken for this morning. */
export function clockTime(minute: Minute): string {
  const day = Math.floor(minute / MINUTES_PER_DAY);
  return day === 0 ? clockValue(minute) : `${clockValue(minute)} (day ${day + 1})`;
}

/** The names of everything that one alternative occupies. */
export function describeBundle({ resourceIds }: Bundle, plan: Plan): string {
  const names = new Map(plan.resources.map(({ id, name }) => [id, name]));
  return resourceIds.map((id) => names.get(id) ?? id).join(" with ");
}

/** When and where a task is, and how firm that is. */
export function describePlace(task: Task, plan: Plan): string {
  const { assignment, bundles, durationMinutes, status } = task;
  if (assignment === null) return "no time yet";
  const bundle = bundles.find(({ id }) => id === assignment.bundleId);
  const time = `${clockTime(assignment.start)} to ${clockTime(assignment.start + durationMinutes)}`;
  const place = bundle === undefined ? time : `${time} on ${describeBundle(bundle, plan)}`;
  return status === "planned" ? place : `${place}, ${status}`;
}

/** Everything an organizer needs to know about one task besides its title, in reading order. */
export function describeTask(task: Task, plan: Plan): readonly string[] {
  const titles = new Map(plan.tasks.map(({ id, title }) => [id, title]));
  const facts = [
    `${task.durationMinutes} min`,
    task.bundles.map((bundle) => describeBundle(bundle, plan)).join(" or "),
  ];
  if (task.predecessorIds.length > 0) {
    facts.push(`after ${task.predecessorIds.map((id) => titles.get(id) ?? id).join("; ")}`);
  }
  facts.push(task.mandatory ? "must be done" : `optional, worth ${task.value}`);
  const { assignment } = task;
  if (assignment === null) return [...facts, "no time yet"];
  const placedOn = task.bundles.find(({ id }) => id === assignment.bundleId);
  const place = placedOn === undefined ? "" : ` on ${describeBundle(placedOn, plan)}`;
  return [...facts, `${START_WORDS[task.status]} ${clockTime(assignment.start)}${place}`];
}

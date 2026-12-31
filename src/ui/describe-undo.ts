import type { UndoneTask, UndoPreview } from "../application/apply-repair.ts";
import type { Assignment, Plan } from "../domain/plan.ts";
import { clockTime, describePlace } from "./describe-plan.ts";

/** Exactly what an undo replaces, one sentence for each change. */
export function describeUndo({ plan, deadline, tasks }: UndoPreview): readonly string[] {
  const words = tasks.map((task) => describeUndoneTask(task, plan));
  if (deadline === null) return words;
  return [`The deadline goes back from ${clockTime(deadline.from)} to ${clockTime(deadline.to)}.`, ...words];
}

function describeUndoneTask({ taskId, title, from, to, pin }: UndoneTask, plan: Plan): string {
  const at = (assignment: Assignment | null): string => {
    const task = plan.tasks.find(({ id }) => id === taskId);
    return task === undefined ? "" : describePlace({ ...task, assignment, status: "planned" }, plan);
  };
  const isMoved = from?.start !== to?.start || from?.bundleId !== to?.bundleId;
  const place = !isMoved
    ? `"${title}" stays at ${at(from)}.`
    : from === null
      ? `"${title}" gets its earlier time back: ${at(to)}.`
      : to === null
        ? `"${title}" loses its time, ${at(from)}.`
        : `"${title}" goes back to ${at(to)}. Its time now is ${at(from)}.`;
  if (pin === null) return place;
  return `${place} ${pin === "lost" ? "The pin that you set since then is lost." : "Its pin comes back."}`;
}

/**
 * What an undo does not bring back. A released pin was saved with the delay,
 * before the repair. Only this page remembers which pins those were, so after a
 * reload the sentence cannot name them.
 */
export function describeReleasedPins({ plan }: UndoPreview, releasedIds: readonly string[]): string {
  const titles = plan.tasks
    .filter(({ id, status }) => status === "planned" && releasedIds.includes(id))
    .map(({ title }) => `"${title}"`);
  return titles.length === 0
    ? "If you released a pin while reporting a delay, it does not come back."
    : `You released the pin on ${titles.join(", ")} while reporting the delay. It does not come back.`;
}

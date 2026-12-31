import { clearPlace, moveTask, pinTask, switchBundle, unpinTask } from "../application/edit-places.ts";
import type { EditResult } from "../application/edit-result.ts";
import type { Plan } from "../domain/plan.ts";

export const SMALL_STEP_MINUTES = 1;
export const LARGE_STEP_MINUTES = 5;

/** The part of a keyboard event that decides what it means. */
export interface KeyPress {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

export type TimelineCommand =
  | { readonly kind: "focus"; readonly to: "previous" | "next" | "first" | "last" }
  | { readonly kind: "open" }
  | { readonly kind: "edit"; readonly edit: (plan: Plan, taskId: string) => EditResult };

/** What a key does while a task has the focus, or null when it belongs to the browser. */
export function commandFor({ key, shiftKey, ctrlKey, altKey, metaKey }: KeyPress): TimelineCommand | null {
  // Alt and an arrow means "back" in browsers, and Ctrl and P prints.
  if (ctrlKey || altKey || metaKey) return null;
  const step = shiftKey ? LARGE_STEP_MINUTES : SMALL_STEP_MINUTES;
  switch (key) {
    case "ArrowUp":
      return { kind: "focus", to: "previous" };
    case "ArrowDown":
      return { kind: "focus", to: "next" };
    case "Home":
      return { kind: "focus", to: "first" };
    case "End":
      return { kind: "focus", to: "last" };
    case "Enter":
      return { kind: "open" };
    case "ArrowLeft":
      return { kind: "edit", edit: (plan, taskId) => moveTask(plan, taskId, -step) };
    case "ArrowRight":
      return { kind: "edit", edit: (plan, taskId) => moveTask(plan, taskId, step) };
    case "b":
    case "B":
      return { kind: "edit", edit: switchBundle };
    case "p":
    case "P":
      return { kind: "edit", edit: togglePin };
    case "Delete":
    case "Backspace":
      return { kind: "edit", edit: clearPlace };
    default:
      return null;
  }
}

export function togglePin(plan: Plan, taskId: string): EditResult {
  const pinned = plan.tasks.some(({ id, status }) => id === taskId && status === "pinned");
  return pinned ? unpinTask(plan, taskId) : pinTask(plan, taskId);
}

/** The task to focus next. The ends do not wrap, so holding a key never loses the place. */
export function focusTarget(
  order: readonly string[],
  current: string,
  to: "previous" | "next" | "first" | "last",
): string | undefined {
  const at = order.indexOf(current);
  switch (to) {
    case "previous":
      return order[Math.max(0, at - 1)];
    case "next":
      return order[Math.min(order.length - 1, at + 1)];
    case "first":
      return order[0];
    case "last":
      return order.at(-1);
  }
}

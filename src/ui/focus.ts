// Elements that something else on the page moves the focus to.
export const SAVE_BAR_ID = "save-bar";
export const NOW_FIELD_ID = "plan-now";
export const TASK_EDITOR_ID = "task-editor";
export const REPAIR_WORK_ID = "repair-work";

/** The prefix keeps ids from an imported file apart from every other id on the page. */
export function timelineTaskId(taskId: string): string {
  return `timeline-task-${taskId}`;
}

/** Focuses an element and brings it into view, which a focus that does not change would not do. */
export function focusElement(elementId: string): void {
  const element = document.getElementById(elementId);
  element?.focus();
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

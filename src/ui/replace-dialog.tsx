import type { PlanVersion } from "../application/plan-store.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";

export interface ReplaceDialogProps {
  /** What would be lost; null when the saved plan disappeared while the organizer was deciding. */
  readonly stored: PlanVersion | null;
  /** Edits on this page that were never saved. They go with the plan. */
  readonly unsavedChanges: boolean;
  readonly onReplace: () => void;
  readonly onKeep: () => void;
}

/** Asks before a saved plan is lost, and says which one. */
export function ReplaceDialog({ stored, unsavedChanges, onReplace, onKeep }: ReplaceDialogProps) {
  const words =
    stored === null
      ? {
          question: "Save this plan?",
          consequence: "The plan that was saved is no longer there, so nothing will be lost.",
          keep: "Cancel",
          replace: "Save it",
        }
      : {
          question: "Replace the saved plan?",
          consequence: `Plan ${stored.planId}, revision ${stored.revision}, will be lost. Keep it and export it first if you may need it.`,
          keep: "Keep the saved plan",
          replace: "Replace it",
        };
  return (
    <ConfirmDialog
      question={words.question}
      keep={words.keep}
      confirm={words.replace}
      onKeep={onKeep}
      onConfirm={onReplace}
    >
      <p>
        {words.consequence}
        {unsavedChanges && " Your unsaved changes on this page will be lost too."}
      </p>
    </ConfirmDialog>
  );
}

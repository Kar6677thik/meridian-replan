import type { ApplyOutcome, UndoOutcome } from "../application/apply-repair.ts";
import type { PlanVersion } from "../application/plan-store.ts";
import type { CreateOutcome, EditOutcome, ExportEditOutcome, ImportOutcome } from "../application/saved-plan.ts";

/**
 * How to get out of a problem. After `drop_edit` there are unsaved edits that
 * belong to an older version and can only be exported or dropped. The other two
 * load what is saved now, and `load_and_repair` also searches it again.
 */
export type WayOut = "drop_edit" | "load" | "load_and_repair";

export interface Problem {
  readonly summary: string;
  readonly details: readonly string[];
  readonly wayOut?: WayOut;
}

export type Refusal = Exclude<
  CreateOutcome | ImportOutcome | EditOutcome | ExportEditOutcome,
  { readonly ok: true } | { readonly code: "replacement_not_confirmed" }
>;

/** Why a save, an import or an edit was refused. */
export function describeRefusal(refusal: Refusal): Problem {
  switch (refusal.code) {
    case "invalid_paste":
      return {
        summary: "Nothing was saved. Fix these and try again:",
        details: refusal.errors.map(({ line, message }) => (line === null ? message : `Line ${line}: ${message}`)),
      };
    case "invalid_snapshot":
      return {
        summary: "The file was refused. Nothing was changed.",
        details: refusal.errors.map(({ path, message }) => (path === "" ? message : `${path}: ${message}`)),
      };
    case "invalid_plan":
      return {
        summary: "Nothing was saved. Fix these first:",
        details: refusal.errors.map(({ message }) => message),
      };
    case "stale_revision":
      return {
        summary: "Nothing was saved, because the plan was changed elsewhere, probably in another tab.",
        details: [
          describeStored(refusal.stored),
          "Your changes are still on this page, but they belong to an older version and cannot be saved over it.",
        ],
        wayOut: "drop_edit",
      };
    case "storage_failed":
      return {
        summary: "The plan is NOT saved. Whatever was saved before is unchanged.",
        details: [refusal.message],
      };
  }
}

/** The steps that start from the saved plan itself, so there are no edits to rescue when they are refused. */
export type PlanStep = "report" | "apply" | "undo";

const STALE_WORDS: Readonly<Record<PlanStep, { readonly summary: string; readonly detail: string }>> = {
  report: {
    summary: "The delay was not recorded, because the plan was changed elsewhere, probably in another tab.",
    detail: "Load the saved plan, then report the delay again.",
  },
  apply: {
    summary: "The repair was not applied, because the plan was changed elsewhere, probably in another tab.",
    detail: "The repair was worked out for an older version, so it no longer fits. A new one has to be found.",
  },
  undo: {
    summary: "Nothing was undone, because the plan was changed elsewhere, probably in another tab.",
    detail: "Load the saved plan to see what can be undone now.",
  },
};

export function describeStepRefusal(
  step: PlanStep,
  refusal: Exclude<ApplyOutcome | UndoOutcome, { readonly ok: true }>,
): Problem {
  switch (refusal.code) {
    case "stale_revision":
      return {
        summary: STALE_WORDS[step].summary,
        details: [describeStored(refusal.stored), STALE_WORDS[step].detail],
        wayOut: step === "apply" ? "load_and_repair" : "load",
      };
    case "deadline_not_confirmed":
      return {
        summary: "The repair was not applied, because nobody agreed to its deadline. The saved plan is unchanged.",
        details: [],
      };
    case "defective_suggestion":
      return {
        summary: "The repair was not applied, because it breaks the rules of the plan. The saved plan is unchanged.",
        details: refusal.violations.map(({ message }) => message),
      };
    case "nothing_to_undo":
      return { summary: "There is no repair to undo. The saved plan is unchanged.", details: [] };
    case "invalid_plan":
    case "storage_failed":
      return describeRefusal(refusal);
  }
}

function describeStored(stored: PlanVersion | null): string {
  return stored === null
    ? "No plan is saved any more."
    : `Revision ${stored.revision} of plan ${stored.planId} is saved now.`;
}

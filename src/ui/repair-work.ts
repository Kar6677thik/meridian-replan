import { useEffect, useState } from "react";
import { previewUndo, type UndoPreviewOutcome } from "../application/apply-repair.ts";
import type { RepairStore } from "../application/plan-store.ts";
import {
  type ComparisonOutcome,
  compareDeadlines,
  continueComparison,
  continuePreview,
  type DeadlineComparison,
  type PreviewOutcome,
  previewRepairs,
  type RepairPreviews,
  type RepairProposal,
} from "../application/repair-preview.ts";
import type { RepairSearch } from "../application/repair-search.ts";
import type { Plan } from "../domain/plan.ts";
import { DEFAULT_MAX_EXPANSIONS } from "../domain/search.ts";
import { clockTime } from "./describe-plan.ts";

/** What to search for. `previous` is an unproven answer to go on from, or null to begin. */
export type RepairQuestion =
  | { readonly kind: "repairs"; readonly previous: RepairPreviews | null }
  | { readonly kind: "deadlines"; readonly previous: DeadlineComparison | null };

export type StoppedOutcome = Exclude<PreviewOutcome | ComparisonOutcome, { readonly ok: true }>;

interface Searching {
  readonly kind: "searching";
  readonly about: Plan;
  readonly question: RepairQuestion;
  readonly maxExpansions: number;
}

/** The answer to a question, with the proposal that is drawn on the timeline, if any. */
type Answered =
  | {
      readonly kind: "repairs";
      readonly about: Plan;
      readonly previews: RepairPreviews;
      readonly shown: RepairProposal | null;
    }
  | {
      readonly kind: "deadlines";
      readonly about: Plan;
      readonly comparison: DeadlineComparison;
      readonly shown: RepairProposal | null;
    };

/** A search on its way, its answer, or why there is none. It is about one saved plan and ends with it. */
export type RepairWork =
  Searching | Answered | { readonly kind: "stopped"; readonly about: Plan; readonly outcome: StoppedOutcome };

export interface RepairDesk {
  /** Null while nothing was asked about the plan on screen. */
  readonly work: RepairWork | null;
  /** The steps that each search may take. */
  readonly maxExpansions: number;
  readonly setMaxExpansions: (maxExpansions: number) => void;
  /** Starts a search about a saved plan, instead of whatever was there before. */
  readonly ask: (about: Plan, question: RepairQuestion) => void;
  /** Stops the search. No suggestion is left, not even an earlier one that it went on from. */
  readonly cancel: () => void;
  /** Draws another proposal on the timeline, or none. */
  readonly show: (proposal: RepairProposal | null) => void;
  readonly clear: () => void;
}

/**
 * Runs one search at a time about the saved plan. `current` is null while there
 * are unsaved edits. Work about any other plan is dropped, and its search is
 * cancelled, so a suggestion can never stand next to facts it does not know.
 */
export function useRepairDesk(search: RepairSearch, current: Plan | null): RepairDesk {
  const [latest, setLatest] = useState<RepairWork | null>(null);
  const [maxExpansions, setMaxExpansions] = useState(DEFAULT_MAX_EXPANSIONS);
  const work = latest !== null && latest.about === current ? latest : null;
  const searching = work?.kind === "searching" ? work : null;

  useEffect(() => {
    if (searching === null) return;
    let isWanted = true;
    void findAnswer(search, searching).then((answer) => {
      if (isWanted) setLatest(answer);
    });
    return () => {
      isWanted = false;
      search.cancel();
    };
  }, [search, searching]);

  return {
    work,
    maxExpansions,
    setMaxExpansions,
    ask: (about, question) => setLatest({ kind: "searching", about, question, maxExpansions }),
    cancel: () => search.cancel(),
    show: (shown) => {
      if (work?.kind === "repairs" || work?.kind === "deadlines") setLatest({ ...work, shown });
    },
    clear: () => setLatest(null),
  };
}

async function findAnswer(search: RepairSearch, { about, question, maxExpansions }: Searching): Promise<RepairWork> {
  if (question.kind === "repairs") {
    const outcome = await (question.previous === null
      ? previewRepairs(search, about, maxExpansions)
      : continuePreview(search, question.previous, maxExpansions));
    if (!outcome.ok) return { kind: "stopped", about, outcome };
    return { kind: "repairs", about, previews: outcome, shown: outcome.proposals[0] ?? null };
  }
  const outcome = await (question.previous === null
    ? compareDeadlines(search, about, maxExpansions)
    : continueComparison(search, question.previous, maxExpansions));
  if (!outcome.ok) return { kind: "stopped", about, outcome };
  // The question is about the later deadline, so that is the side to look at first.
  return {
    kind: "deadlines",
    about,
    comparison: outcome,
    shown: outcome.extended.proposal ?? outcome.current.proposal,
  };
}

/** The proposal to draw on the timeline, under the name that its card has. */
export function nameShown(
  work: RepairWork | null,
): { readonly name: string; readonly proposal: RepairProposal } | null {
  if ((work?.kind !== "repairs" && work?.kind !== "deadlines") || work.shown === null) return null;
  const { shown } = work;
  const name =
    work.kind === "repairs"
      ? `repair ${work.previews.proposals.indexOf(shown) + 1}`
      : `the plan for ${clockTime(shown.plan.deadline)}`;
  return { name, proposal: shown };
}

/** What an undo would do to the saved plan, or null while that is not known. */
export function useUndoPreview(store: RepairStore, saved: Plan | null): UndoPreviewOutcome | null {
  const [found, setFound] = useState<{ readonly about: Plan; readonly outcome: UndoPreviewOutcome } | null>(null);
  useEffect(() => {
    if (saved === null) return;
    let isWanted = true;
    void previewUndo(store, saved).then((outcome) => {
      if (isWanted) setFound({ about: saved, outcome });
    });
    return () => {
      isWanted = false;
    };
  }, [store, saved]);
  return found !== null && found.about === saved ? found.outcome : null;
}
